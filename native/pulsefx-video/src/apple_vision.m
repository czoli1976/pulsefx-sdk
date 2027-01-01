#import <Accelerate/Accelerate.h>
#import <CoreVideo/CoreVideo.h>
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <VideoToolbox/VideoToolbox.h>
#import <Vision/Vision.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

@interface PfxVisionHandle : NSObject {
@public
    VNGeneratePersonSegmentationRequest *request API_AVAILABLE(macos(12.0), ios(15.0));
    int32_t quality;
    VTPixelTransferSessionRef vt_session;
    CVPixelBufferRef nv12_buf;
    uint32_t buf_w;
    uint32_t buf_h;
    uint8_t *scratch_u;
    uint8_t *scratch_v;
    size_t scratch_chroma_cap;
    uint8_t *mask_buf;
    size_t mask_cap;
}
@end

@implementation PfxVisionHandle
- (void)dealloc {
    if (@available(macOS 12.0, iOS 16.0, *)) {
      if (vt_session != NULL) {
        VTPixelTransferSessionInvalidate(vt_session);
        CFRelease(vt_session);
        vt_session = NULL;
    }
    }
    if (nv12_buf != NULL) {
        CVPixelBufferRelease(nv12_buf);
        nv12_buf = NULL;
    }
    if (scratch_u != NULL) {
        free(scratch_u);
        scratch_u = NULL;
    }
    if (scratch_v != NULL) {
        free(scratch_v);
        scratch_v = NULL;
    }
    scratch_chroma_cap = 0;
    if (mask_buf != NULL) {
        free(mask_buf);
        mask_buf = NULL;
        mask_cap = 0;
    }
}
@end

static int32_t ensure_nv12_buf(
    PfxVisionHandle *h,
    uint32_t even_w,
    uint32_t even_h,
    uint32_t *out_dst_w,
    uint32_t *out_dst_h
) {
    // Fast and Balanced output 256x192 / 512x384 masks anyway; scale larger inputs
    // so the long side is at most 640 px (e.g. 1280x720 and 1920x1080 -> 640x360).
    uint32_t dst_w = even_w;
    uint32_t dst_h = even_h;
    if (h->quality != 2 && (even_w > 640 || even_h > 640)) {
        float long_side = (float)(even_w > even_h ? even_w : even_h);
        float scale = 640.0f / long_side;
        dst_w = ((uint32_t)((float)even_w * scale + 0.5f)) & ~1u;
        dst_h = ((uint32_t)((float)even_h * scale + 0.5f)) & ~1u;
        if (dst_w < 2) dst_w = 2;
        if (dst_h < 2) dst_h = 2;
    }

    if (h->nv12_buf == NULL || h->buf_w != dst_w || h->buf_h != dst_h) {
        if (h->nv12_buf != NULL) {
            CVPixelBufferRelease(h->nv12_buf);
            h->nv12_buf = NULL;
        }
        NSDictionary *attrs = @{
            (id)kCVPixelBufferIOSurfacePropertiesKey : @{},
            (id)kCVPixelBufferMetalCompatibilityKey : @YES,
        };
        CVPixelBufferRef pb = NULL;
        CVReturn cr = CVPixelBufferCreate(
            kCFAllocatorDefault,
            dst_w,
            dst_h,
            kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
            (__bridge CFDictionaryRef)attrs,
            &pb
        );
        if (cr != kCVReturnSuccess || pb == NULL) {
            return -3;
        }
        h->nv12_buf = pb;
        h->buf_w = dst_w;
        h->buf_h = dst_h;
    }

    *out_dst_w = dst_w;
    *out_dst_h = dst_h;
    return 0;
}

// Vision returns an oriented mask. Undo EXIF orientation before consumers sample
// the unchanged camera buffer. Upright buffers retain the zero-copy fast path.
static CVPixelBufferRef camera_space_mask(CVPixelBufferRef input, uint32_t orientation) {
    if (input == NULL) return NULL;
    if (orientation < 2 || orientation > 8) return CVPixelBufferRetain(input);
    size_t sw = CVPixelBufferGetWidth(input), sh = CVPixelBufferGetHeight(input);
    BOOL swapped = orientation >= 5;
    size_t dw = swapped ? sh : sw, dh = swapped ? sw : sh;
    NSDictionary *attrs = @{ (id)kCVPixelBufferIOSurfacePropertiesKey: @{},
                              (id)kCVPixelBufferMetalCompatibilityKey: @YES };
    CVPixelBufferRef output = NULL;
    if (CVPixelBufferCreate(kCFAllocatorDefault, dw, dh, kCVPixelFormatType_OneComponent8,
                           (__bridge CFDictionaryRef)attrs, &output) != kCVReturnSuccess) return NULL;
    if (CVPixelBufferLockBaseAddress(input, kCVPixelBufferLock_ReadOnly) != kCVReturnSuccess) {
        CVPixelBufferRelease(output); return NULL;
    }
    if (CVPixelBufferLockBaseAddress(output, 0) != kCVReturnSuccess) {
        CVPixelBufferUnlockBaseAddress(input, kCVPixelBufferLock_ReadOnly);
        CVPixelBufferRelease(output); return NULL;
    }
    const uint8_t *src = CVPixelBufferGetBaseAddress(input);
    uint8_t *dst = CVPixelBufferGetBaseAddress(output);
    size_t ss = CVPixelBufferGetBytesPerRow(input), ds = CVPixelBufferGetBytesPerRow(output);
    if (src != NULL && dst != NULL) {
        for (size_t y = 0; y < dh; ++y) for (size_t x = 0; x < dw; ++x) {
            size_t sx = x, sy = y;
            switch (orientation) {
                case 2: sx = sw - 1 - x; break;
                case 3: sx = sw - 1 - x; sy = sh - 1 - y; break;
                case 4: sy = sh - 1 - y; break;
                case 5: sx = y; sy = x; break;
                case 6: sx = sw - 1 - y; sy = x; break;
                case 7: sx = sw - 1 - y; sy = sh - 1 - x; break;
                case 8: sx = y; sy = sh - 1 - x; break;
            }
            dst[y * ds + x] = src[sy * ss + sx];
        }
    }
    CVPixelBufferUnlockBaseAddress(output, 0);
    CVPixelBufferUnlockBaseAddress(input, kCVPixelBufferLock_ReadOnly);
    if (src == NULL || dst == NULL) { CVPixelBufferRelease(output); return NULL; }
    return output;
}

static int32_t run_vision_and_read_mask(
    PfxVisionHandle *h,
    uint32_t cg_orientation,
    const uint8_t **out_mask,
    uint32_t *out_w,
    uint32_t *out_h
) API_AVAILABLE(macos(12.0), ios(15.0)) {
    CGImagePropertyOrientation ori =
        (cg_orientation >= 1 && cg_orientation <= 8)
            ? (CGImagePropertyOrientation)cg_orientation
            : kCGImagePropertyOrientationUp;

    VNImageRequestHandler *handler = [[VNImageRequestHandler alloc]
        initWithCVPixelBuffer:h->nv12_buf
                  orientation:ori
                      options:@{}];
    NSError *err = nil;
    BOOL ok = [handler performRequests:@[ h->request ] error:&err];
    if (!ok || err != nil) {
        return -5;
    }

    VNPixelBufferObservation *obs = h->request.results.firstObject;
    if (obs == nil) {
        return -6;
    }
    CVPixelBufferRef aligned = camera_space_mask(obs.pixelBuffer, cg_orientation);
    id mask_owner = CFBridgingRelease(aligned);
    CVPixelBufferRef mask_pb = (__bridge CVPixelBufferRef)mask_owner;
    if (mask_pb == NULL) {
        return -7;
    }

    uint32_t mw = (uint32_t)CVPixelBufferGetWidth(mask_pb);
    uint32_t mh = (uint32_t)CVPixelBufferGetHeight(mask_pb);
    if (mw == 0 || mh == 0) {
        return -8;
    }
    size_t needed = (size_t)mw * (size_t)mh;
    if (needed > h->mask_cap) {
        uint8_t *next = (uint8_t *)realloc(h->mask_buf, needed);
        if (!next) {
            return -9;
        }
        h->mask_buf = next;
        h->mask_cap = needed;
    }

    CVReturn lock_ret = CVPixelBufferLockBaseAddress(mask_pb, kCVPixelBufferLock_ReadOnly);
    if (lock_ret != kCVReturnSuccess) {
        return -10;
    }
    const uint8_t *src_mask = (const uint8_t *)CVPixelBufferGetBaseAddress(mask_pb);
    size_t src_stride = CVPixelBufferGetBytesPerRow(mask_pb);
    for (uint32_t row = 0; row < mh; ++row) {
        memcpy(h->mask_buf + (size_t)row * mw, src_mask + row * src_stride, mw);
    }
    CVPixelBufferUnlockBaseAddress(mask_pb, kCVPixelBufferLock_ReadOnly);

    *out_mask = h->mask_buf;
    *out_w = mw;
    *out_h = mh;
    return 0;
}

void *pfx_vision_create(int32_t quality_level) {
    @autoreleasepool {
        if (@available(macOS 12.0, iOS 15.0, *)) {
            PfxVisionHandle *h = [[PfxVisionHandle alloc] init];
            if (!h) {
                return NULL;
            }
            VNGeneratePersonSegmentationRequest *req =
                [[VNGeneratePersonSegmentationRequest alloc] init];
            switch (quality_level) {
                case 0:
                    req.qualityLevel = VNGeneratePersonSegmentationRequestQualityLevelFast;
                    break;
                case 2:
                    req.qualityLevel = VNGeneratePersonSegmentationRequestQualityLevelAccurate;
                    break;
                default:
                    req.qualityLevel = VNGeneratePersonSegmentationRequestQualityLevelBalanced;
                    break;
            }
            req.outputPixelFormat = kCVPixelFormatType_OneComponent8;
            h->request = req;
            h->quality = quality_level;
            h->vt_session = NULL;
            h->nv12_buf = NULL;
            h->buf_w = 0;
            h->buf_h = 0;
            h->scratch_u = NULL;
            h->scratch_v = NULL;
            h->scratch_chroma_cap = 0;
            h->mask_buf = NULL;
            h->mask_cap = 0;
            return (void *)CFBridgingRetain(h);
        }
        return NULL;
    }
}

void pfx_vision_destroy(void *handle) {
    if (handle != NULL) {
        @autoreleasepool {
            (void)CFBridgingRelease(handle);
        }
    }
}

int32_t pfx_vision_segment_i420(
    void *handle,
    const uint8_t *y,
    uint32_t y_stride,
    const uint8_t *u,
    uint32_t u_stride,
    const uint8_t *v,
    uint32_t v_stride,
    uint32_t width,
    uint32_t height,
    uint32_t cg_orientation,
    const uint8_t **out_mask,
    uint32_t *out_w,
    uint32_t *out_h
) {
    if (handle == NULL || y == NULL || u == NULL || v == NULL || out_mask == NULL ||
        out_w == NULL || out_h == NULL) {
        return -1;
    }
    uint32_t even_w = width & ~1u;
    uint32_t even_h = height & ~1u;
    if (even_w == 0 || even_h == 0) {
        return -2;
    }

    @autoreleasepool {
        if (@available(macOS 12.0, iOS 15.0, *)) {
            PfxVisionHandle *h = (__bridge PfxVisionHandle *)handle;
            uint32_t dst_w = 0, dst_h = 0;
            int32_t rc = ensure_nv12_buf(h, even_w, even_h, &dst_w, &dst_h);
            if (rc != 0) return rc;

            CVReturn lock_ret = CVPixelBufferLockBaseAddress(h->nv12_buf, 0);
            if (lock_ret != kCVReturnSuccess) {
                return -4;
            }
            uint8_t *dst_y = (uint8_t *)CVPixelBufferGetBaseAddressOfPlane(h->nv12_buf, 0);
            size_t dst_y_stride = CVPixelBufferGetBytesPerRowOfPlane(h->nv12_buf, 0);
            uint8_t *dst_uv = (uint8_t *)CVPixelBufferGetBaseAddressOfPlane(h->nv12_buf, 1);
            size_t dst_uv_stride = CVPixelBufferGetBytesPerRowOfPlane(h->nv12_buf, 1);

            uint32_t scw = even_w / 2;
            uint32_t sch = even_h / 2;
            uint32_t dcw = dst_w / 2;
            uint32_t dch = dst_h / 2;
            vImage_Error ve = kvImageNoError;

            if (dst_w != even_w || dst_h != even_h) {
                size_t chroma_needed = (size_t)dcw * (size_t)dch;
                if (chroma_needed > h->scratch_chroma_cap) {
                    uint8_t *nu = (uint8_t *)realloc(h->scratch_u, chroma_needed);
                    uint8_t *nv = (uint8_t *)realloc(h->scratch_v, chroma_needed);
                    if (!nu || !nv) {
                        if (nu) h->scratch_u = nu;
                        if (nv) h->scratch_v = nv;
                        CVPixelBufferUnlockBaseAddress(h->nv12_buf, 0);
                        return -12;
                    }
                    h->scratch_u = nu;
                    h->scratch_v = nv;
                    h->scratch_chroma_cap = chroma_needed;
                }

                vImage_Buffer srcY = { (void *)y, even_h, even_w, y_stride };
                vImage_Buffer dstY = { dst_y, dst_h, dst_w, dst_y_stride };
                ve = vImageScale_Planar8(&srcY, &dstY, NULL, kvImageNoFlags);

                if (ve == kvImageNoError) {
                    vImage_Buffer srcU = { (void *)u, sch, scw, u_stride };
                    vImage_Buffer tmpU = { h->scratch_u, dch, dcw, dcw };
                    ve = vImageScale_Planar8(&srcU, &tmpU, NULL, kvImageNoFlags);
                }
                if (ve == kvImageNoError) {
                    vImage_Buffer srcV = { (void *)v, sch, scw, v_stride };
                    vImage_Buffer tmpV = { h->scratch_v, dch, dcw, dcw };
                    ve = vImageScale_Planar8(&srcV, &tmpV, NULL, kvImageNoFlags);
                }
                if (ve == kvImageNoError) {
                    vImage_Buffer tmpU = { h->scratch_u, dch, dcw, dcw };
                    vImage_Buffer tmpV = { h->scratch_v, dch, dcw, dcw };
                    const vImage_Buffer *srcPlanes[2] = { &tmpU, &tmpV };
                    void *dstChannels[2] = { dst_uv, dst_uv + 1 };
                    ve = vImageConvert_PlanarToChunky8(
                        srcPlanes, dstChannels, 2, 2, dcw, dch, dst_uv_stride, kvImageNoFlags
                    );
                }
            } else {
                for (uint32_t row = 0; row < even_h; ++row) {
                    memcpy(dst_y + row * dst_y_stride, y + row * y_stride, even_w);
                }
                vImage_Buffer srcU = { (void *)u, sch, scw, u_stride };
                vImage_Buffer srcV = { (void *)v, sch, scw, v_stride };
                const vImage_Buffer *srcPlanes[2] = { &srcU, &srcV };
                void *dstChannels[2] = { dst_uv, dst_uv + 1 };
                ve = vImageConvert_PlanarToChunky8(
                    srcPlanes, dstChannels, 2, 2, scw, sch, dst_uv_stride, kvImageNoFlags
                );
            }
            CVPixelBufferUnlockBaseAddress(h->nv12_buf, 0);
            if (ve != kvImageNoError) {
                return -13;
            }

            return run_vision_and_read_mask(h, cg_orientation, out_mask, out_w, out_h);
        }
        return -11;
    }
}

int32_t pfx_vision_segment_nv12(
    void *handle,
    const uint8_t *y,
    uint32_t y_stride,
    const uint8_t *uv,
    uint32_t uv_stride,
    uint32_t width,
    uint32_t height,
    uint32_t cg_orientation,
    const uint8_t **out_mask,
    uint32_t *out_w,
    uint32_t *out_h
) {
    if (handle == NULL || y == NULL || uv == NULL || out_mask == NULL ||
        out_w == NULL || out_h == NULL) {
        return -1;
    }
    uint32_t even_w = width & ~1u;
    uint32_t even_h = height & ~1u;
    if (even_w == 0 || even_h == 0) {
        return -2;
    }

    @autoreleasepool {
        if (@available(macOS 12.0, iOS 15.0, *)) {
            PfxVisionHandle *h = (__bridge PfxVisionHandle *)handle;
            uint32_t dst_w = 0, dst_h = 0;
            int32_t rc = ensure_nv12_buf(h, even_w, even_h, &dst_w, &dst_h);
            if (rc != 0) return rc;

            CVReturn lock_ret = CVPixelBufferLockBaseAddress(h->nv12_buf, 0);
            if (lock_ret != kCVReturnSuccess) {
                return -4;
            }
            uint8_t *dst_y = (uint8_t *)CVPixelBufferGetBaseAddressOfPlane(h->nv12_buf, 0);
            size_t dst_y_stride = CVPixelBufferGetBytesPerRowOfPlane(h->nv12_buf, 0);
            uint8_t *dst_uv = (uint8_t *)CVPixelBufferGetBaseAddressOfPlane(h->nv12_buf, 1);
            size_t dst_uv_stride = CVPixelBufferGetBytesPerRowOfPlane(h->nv12_buf, 1);

            vImage_Error ve = kvImageNoError;
            if (dst_w != even_w || dst_h != even_h) {
                // Direct biplanar SIMD downscale — zero scratch buffers, zero planar<->chunky conversion.
                vImage_Buffer srcY = { (void *)y, even_h, even_w, y_stride };
                vImage_Buffer dstY = { dst_y, dst_h, dst_w, dst_y_stride };
                ve = vImageScale_Planar8(&srcY, &dstY, NULL, kvImageNoFlags);

                if (ve == kvImageNoError) {
                    vImage_Buffer srcUV = { (void *)uv, even_h / 2, even_w / 2, uv_stride };
                    vImage_Buffer dstUV = { dst_uv, dst_h / 2, dst_w / 2, dst_uv_stride };
                    ve = vImageScale_CbCr8(&srcUV, &dstUV, NULL, kvImageNoFlags);
                }
            } else {
                for (uint32_t row = 0; row < even_h; ++row) {
                    memcpy(dst_y + row * dst_y_stride, y + row * y_stride, even_w);
                }
                uint32_t ch = even_h / 2;
                for (uint32_t row = 0; row < ch; ++row) {
                    memcpy(dst_uv + row * dst_uv_stride, uv + row * uv_stride, even_w);
                }
            }
            CVPixelBufferUnlockBaseAddress(h->nv12_buf, 0);
            if (ve != kvImageNoError) {
                return -13;
            }

            return run_vision_and_read_mask(h, cg_orientation, out_mask, out_w, out_h);
        }
        return -11;
    }
}

/// Zero-copy Vision path: runs directly on the caller's IOSurface CVPixelBufferRef
/// and returns a retained (+1) OneComponent8 mask CVPixelBufferRef (no CPU copies).
int32_t pfx_vision_segment_cvpb(
    void *handle,
    void *in_cvpb,
    uint32_t cg_orientation,
    void **out_mask_cvpb,
    uint32_t *out_w,
    uint32_t *out_h
) {
    if (handle == NULL || in_cvpb == NULL || out_mask_cvpb == NULL ||
        out_w == NULL || out_h == NULL) {
        return -1;
    }
    @autoreleasepool {
        if (@available(macOS 12.0, iOS 15.0, *)) {
            PfxVisionHandle *h = (__bridge PfxVisionHandle *)handle;
            CVPixelBufferRef pb = (CVPixelBufferRef)in_cvpb;
            uint32_t in_w = (uint32_t)CVPixelBufferGetWidth(pb);
            uint32_t in_h = (uint32_t)CVPixelBufferGetHeight(pb);
            CVPixelBufferRef vision_pb = pb;
            if (@available(macOS 12.0, iOS 16.0, *)) {
            if (h->quality != 2 && (in_w > 640 || in_h > 640)) {
                uint32_t dst_w = 0, dst_h = 0;
                if (ensure_nv12_buf(h, in_w & ~1u, in_h & ~1u, &dst_w, &dst_h) == 0) {
                    if (h->vt_session == NULL) {
                        VTPixelTransferSessionRef sess = NULL;
                        if (VTPixelTransferSessionCreate(kCFAllocatorDefault, &sess) == noErr) {
                            h->vt_session = sess;
                        }
                    }
                    if (h->vt_session != NULL &&
                        VTPixelTransferSessionTransferImage(h->vt_session, pb, h->nv12_buf) == noErr) {
                        vision_pb = h->nv12_buf;
                    }
                }
            }
            }
            CGImagePropertyOrientation ori =
                (cg_orientation >= 1 && cg_orientation <= 8)
                    ? (CGImagePropertyOrientation)cg_orientation
                    : kCGImagePropertyOrientationUp;

            VNImageRequestHandler *handler = [[VNImageRequestHandler alloc]
                initWithCVPixelBuffer:vision_pb
                          orientation:ori
                              options:@{}];
            NSError *err = nil;
            BOOL ok = [handler performRequests:@[ h->request ] error:&err];
            if (!ok || err != nil) {
                return -5;
            }
            VNPixelBufferObservation *obs = h->request.results.firstObject;
            if (obs == nil || obs.pixelBuffer == NULL) {
                return -6;
            }
            CVPixelBufferRef mask_pb = obs.pixelBuffer;
            uint32_t mw = (uint32_t)CVPixelBufferGetWidth(mask_pb);
            uint32_t mh = (uint32_t)CVPixelBufferGetHeight(mask_pb);
            if (mw == 0 || mh == 0) {
                return -8;
            }
            CVPixelBufferRef aligned = camera_space_mask(mask_pb, cg_orientation);
            if (aligned == NULL) return -9;
            *out_mask_cvpb = (void *)aligned;
            *out_w = (uint32_t)CVPixelBufferGetWidth(aligned);
            *out_h = (uint32_t)CVPixelBufferGetHeight(aligned);
            return 0;
        }
        return -11;
    }
}

