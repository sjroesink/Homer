#pragma once

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    bool is_sensor_dock;
    bool has_ir_tx;
    bool has_ir_rx;
    bool has_radar;
    bool has_temp_humidity;
} homer_dock_caps_t;

void homer_dock_init(void);
void homer_dock_get_caps(homer_dock_caps_t *out_caps);
const char *homer_dock_get_type_str(void);

#ifdef __cplusplus
}
#endif
