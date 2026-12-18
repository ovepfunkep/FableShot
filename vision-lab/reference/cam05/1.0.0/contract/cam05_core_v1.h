/* Proposed port boundary. Declarations only. A owns implementations, B owns JNI. */
#ifndef FABLESHOT_CAM05_CORE_V1_H
#define FABLESHOT_CAM05_CORE_V1_H
#include <stddef.h>
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
typedef struct cam05_engine cam05_engine;
typedef struct {
    const uint8_t *bgr;
    size_t capacity_bytes;
    uint32_t width, height, row_stride_bytes;
} cam05_bgr_frame;
typedef struct {
    uint8_t *utf8; /* Owned by the core; release after copying to the Java byte[]. */
    size_t byte_count;
} cam05_reply;

/* ABI 1. Null handle on unsupported ABI or allocation failure. */
cam05_engine *cam05_create(uint32_t abi_version);
/* Synchronous. Data borrowed until return. Nonzero transport code for failure
   to construct a reply. All normal analysis outcomes use PORT.md JSON. */
int cam05_analyze(cam05_engine *, int64_t request_id, const cam05_bgr_frame *, cam05_reply *);
/* Thread-safe, idempotent and specific to the indicated active request. */
void cam05_cancel(cam05_engine *, int64_t request_id);
void cam05_release_reply(cam05_reply *);
/* Caller joins active analysis/cancel operations before destroying the handle. */
void cam05_destroy(cam05_engine *);
#ifdef __cplusplus
}
#endif
#endif
