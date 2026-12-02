#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

esp_err_t homer_mww_init(void);

esp_err_t homer_mww_load_model(
    const char *id,
    const char *name,
    const uint8_t *tflite_data,
    size_t tflite_len,
    float probability_cutoff,
    int sliding_window_size,
    size_t tensor_arena_size
);

/**
 * Feed 16kHz 16-bit mono PCM audio samples into the microWakeWord engine.
 * Returns true if the active wake word was detected.
 */
bool homer_mww_feed(const int16_t *pcm16k, size_t samples);

/**
 * Reset frontend spectrogram state, TFLM streaming variables, and probability window.
 */
void homer_mww_reset(void);

const char *homer_mww_get_active_id(void);
const char *homer_mww_get_active_name(void);
const char *homer_mww_get_active_sha256(void);
float homer_mww_take_peak_prob(void);

#ifdef __cplusplus
}
#endif
