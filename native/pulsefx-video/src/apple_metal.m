#import <CoreVideo/CoreVideo.h>
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include <stdint.h>

void *pfx_metal_cache_create(void *mtl_device) {
    if (mtl_device == NULL) return NULL;
    @autoreleasepool {
        id<MTLDevice> dev = (__bridge id<MTLDevice>)mtl_device;
        CVMetalTextureCacheRef cache = NULL;
        CVReturn cr = CVMetalTextureCacheCreate(
            kCFAllocatorDefault,
            NULL,
            dev,
            NULL,
            &cache
        );
        if (cr != kCVReturnSuccess || cache == NULL) {
            return NULL;
        }
        return (void *)cache;
    }
}

void pfx_metal_cache_destroy(void *cache) {
    if (cache != NULL) {
        CVMetalTextureCacheRef c = (CVMetalTextureCacheRef)cache;
        CVMetalTextureCacheFlush(c, 0);
        CFRelease(c);
    }
}

void pfx_metal_cache_flush(void *cache) {
    if (cache != NULL) {
        CVMetalTextureCacheFlush((CVMetalTextureCacheRef)cache, 0);
    }
}

int32_t pfx_metal_wrap_plane(
    void *cache,
    void *cv_pixel_buffer,
    size_t plane_index,
    int32_t is_rg8,
    uint32_t width,
    uint32_t height,
    void **out_cv_tex,
    void **out_mtl_tex
) {
    if (cache == NULL || cv_pixel_buffer == NULL || out_cv_tex == NULL || out_mtl_tex == NULL) {
        return -1;
    }
    @autoreleasepool {
        MTLPixelFormat fmt = is_rg8 ? MTLPixelFormatRG8Unorm : MTLPixelFormatR8Unorm;
        CVMetalTextureRef cv_tex = NULL;
        CVReturn cr = CVMetalTextureCacheCreateTextureFromImage(
            kCFAllocatorDefault,
            (CVMetalTextureCacheRef)cache,
            (CVPixelBufferRef)cv_pixel_buffer,
            NULL,
            fmt,
            width,
            height,
            plane_index,
            &cv_tex
        );
        if (cr != kCVReturnSuccess || cv_tex == NULL) {
            return (int32_t)cr;
        }
        id<MTLTexture> mtl_tex = CVMetalTextureGetTexture(cv_tex);
        if (mtl_tex == nil) {
            CFRelease(cv_tex);
            return -2;
        }
        *out_cv_tex = (void *)cv_tex;
        *out_mtl_tex = (__bridge_retained void *)mtl_tex;
        return 0;
    }
}

void pfx_cf_release(void *cf_ref) {
    if (cf_ref != NULL) {
        CFRelease((CFTypeRef)cf_ref);
    }
}

void *pfx_cv_pool_create(uint32_t width, uint32_t height) {
    @autoreleasepool {
        NSDictionary *pb_attrs = @{
            (id)kCVPixelBufferPixelFormatTypeKey : @(kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange),
            (id)kCVPixelBufferWidthKey : @(width),
            (id)kCVPixelBufferHeightKey : @(height),
            (id)kCVPixelBufferIOSurfacePropertiesKey : @{},
            (id)kCVPixelBufferMetalCompatibilityKey : @YES,
        };
        CVPixelBufferPoolRef pool = NULL;
        CVReturn cr = CVPixelBufferPoolCreate(
            kCFAllocatorDefault,
            NULL,
            (__bridge CFDictionaryRef)pb_attrs,
            &pool
        );
        if (cr != kCVReturnSuccess || pool == NULL) {
            return NULL;
        }
        return (void *)pool;
    }
}

void *pfx_cv_pool_alloc(void *pool) {
    if (pool == NULL) return NULL;
    CVPixelBufferRef pb = NULL;
    CVReturn cr = CVPixelBufferPoolCreatePixelBuffer(
        kCFAllocatorDefault,
        (CVPixelBufferPoolRef)pool,
        &pb
    );
    if (cr != kCVReturnSuccess || pb == NULL) {
        return NULL;
    }
    return (void *)pb;
}

void pfx_cv_pool_destroy(void *pool) {
    if (pool != NULL) {
        CVPixelBufferPoolFlush((CVPixelBufferPoolRef)pool, kCVPixelBufferPoolFlushExcessBuffers);
        CFRelease((CVPixelBufferPoolRef)pool);
    }
}

int32_t pfx_cv_pixel_buffer_info(
    void *pb,
    uint32_t *out_w,
    uint32_t *out_h,
    uint32_t *out_is_nv12
) {
    if (pb == NULL || out_w == NULL || out_h == NULL || out_is_nv12 == NULL) {
        return -1;
    }
    CVPixelBufferRef ref = (CVPixelBufferRef)pb;
    *out_w = (uint32_t)CVPixelBufferGetWidth(ref);
    *out_h = (uint32_t)CVPixelBufferGetHeight(ref);
    OSType fmt = CVPixelBufferGetPixelFormatType(ref);
    *out_is_nv12 = (fmt == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange ||
                    fmt == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange)
                       ? 1u
                       : 0u;
    return 0;
}

void *pfx_cv_retain(void *pb) {
    if (pb == NULL) return NULL;
    return (void *)CVPixelBufferRetain((CVPixelBufferRef)pb);
}

void pfx_cv_release(void *pb) {
    if (pb != NULL) {
        CVPixelBufferRelease((CVPixelBufferRef)pb);
    }
}

int32_t pfx_cv_lock_nv12_ro(
    void *pb,
    const uint8_t **y,
    uint32_t *y_stride,
    const uint8_t **uv,
    uint32_t *uv_stride,
    uint32_t *w,
    uint32_t *h
) {
    if (pb == NULL || y == NULL || y_stride == NULL || uv == NULL || uv_stride == NULL ||
        w == NULL || h == NULL) {
        return -1;
    }
    CVPixelBufferRef ref = (CVPixelBufferRef)pb;
    if (CVPixelBufferGetPlaneCount(ref) < 2) {
        return -2;
    }
    CVReturn cr = CVPixelBufferLockBaseAddress(ref, kCVPixelBufferLock_ReadOnly);
    if (cr != kCVReturnSuccess) {
        return (int32_t)cr;
    }
    *y = (const uint8_t *)CVPixelBufferGetBaseAddressOfPlane(ref, 0);
    *y_stride = (uint32_t)CVPixelBufferGetBytesPerRowOfPlane(ref, 0);
    *uv = (const uint8_t *)CVPixelBufferGetBaseAddressOfPlane(ref, 1);
    *uv_stride = (uint32_t)CVPixelBufferGetBytesPerRowOfPlane(ref, 1);
    *w = (uint32_t)CVPixelBufferGetWidth(ref);
    *h = (uint32_t)CVPixelBufferGetHeight(ref);
    return 0;
}

void pfx_cv_unlock_ro(void *pb) {
    if (pb != NULL) {
        CVPixelBufferUnlockBaseAddress((CVPixelBufferRef)pb, kCVPixelBufferLock_ReadOnly);
    }
}
