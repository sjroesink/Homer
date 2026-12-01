#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "homer_config.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef void (*homer_net_pcm_rx_cb_t)(const uint8_t *pcm, size_t len);
typedef void (*homer_net_chime_cb_t)(const char *chime_name);

void homer_net_init(homer_net_pcm_rx_cb_t on_tts_pcm, homer_net_chime_cb_t on_chime);
void homer_net_apply_config(const homer_config_t *cfg);
bool homer_net_is_bridge_connected(void);

bool homer_net_send_wake(const char *turn_id, const char *trigger);
bool homer_net_send_audio(const int16_t *pcm, size_t samples);
bool homer_net_send_eos(const char *turn_id, const char *reason);
void homer_net_send_mute_state(bool muted);
void homer_net_send_tile_action(int tile_index, const char *entity_id);
void homer_net_send_sensor_telemetry(bool has_temp, float temp_c, float hum_pct, bool has_pres, bool presence);
void homer_net_send_ir_learned(
    const char *request_id,
    bool ok,
    uint32_t carrier_hz,
    const uint16_t *timings,
    size_t count,
    const char *reason
);

#ifdef __cplusplus
}
#endif
