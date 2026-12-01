#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

esp_err_t homer_ir_send(uint32_t carrier_hz, const uint16_t *timings_us, size_t count, int repeats);
esp_err_t homer_ir_learn_async(const char *request_id, int timeout_ms);

#ifdef __cplusplus
}
#endif
