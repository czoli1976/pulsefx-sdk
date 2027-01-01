// Exercise the exact camera-space conversion used by both Vision output paths.
#import "../src/apple_vision.m"
#include <assert.h>

int main(void) {
    @autoreleasepool {
        CVPixelBufferRef input = NULL;
        assert(CVPixelBufferCreate(NULL, 4, 2, kCVPixelFormatType_OneComponent8, NULL, &input) == 0);
        assert(CVPixelBufferLockBaseAddress(input, 0) == 0);
        uint8_t *bytes = CVPixelBufferGetBaseAddress(input);
        size_t stride = CVPixelBufferGetBytesPerRow(input);
        for (size_t y = 0; y < 2; ++y) for (size_t x = 0; x < 4; ++x) bytes[y*stride+x] = (uint8_t)(1+y*4+x);
        CVPixelBufferUnlockBaseAddress(input, 0);
        const uint8_t expected[8][8] = {
            {1,2,3,4,5,6,7,8}, {4,3,2,1,8,7,6,5},
            {8,7,6,5,4,3,2,1}, {5,6,7,8,1,2,3,4},
            {1,5,2,6,3,7,4,8}, {4,8,3,7,2,6,1,5},
            {8,4,7,3,6,2,5,1}, {5,1,6,2,7,3,8,4}
        };
        for (uint32_t orientation = 1; orientation <= 8; ++orientation) {
            CVPixelBufferRef output = camera_space_mask(input, orientation);
            assert(output != NULL);
            size_t w = orientation >= 5 ? 2 : 4, h = 8/w;
            assert(CVPixelBufferGetWidth(output) == w && CVPixelBufferGetHeight(output) == h);
            assert(CVPixelBufferLockBaseAddress(output, kCVPixelBufferLock_ReadOnly) == 0);
            const uint8_t *out = CVPixelBufferGetBaseAddress(output);
            size_t row_stride = CVPixelBufferGetBytesPerRow(output);
            for (size_t y = 0; y < h; ++y) for (size_t x = 0; x < w; ++x)
                assert(out[y*row_stride+x] == expected[orientation-1][y*w+x]);
            CVPixelBufferUnlockBaseAddress(output, kCVPixelBufferLock_ReadOnly);
            CVPixelBufferRelease(output);
        }
        CVPixelBufferRelease(input);
        assert(camera_space_mask(NULL, 6) == NULL);
    }
    return 0;
}
