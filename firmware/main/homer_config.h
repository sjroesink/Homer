#pragma once

#include <stdbool.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

#define HOMER_FW_VERSION "0.3.10"

typedef struct {
    char wifi_ssid[64];
    char wifi_pass[64];
    char bridge_url[192];
    char device_name[64];
    char device_token[128];
    char device_id[32];
    bool configured;
} homer_config_t;

typedef void (*homer_config_updated_cb_t)(const homer_config_t *cfg);

esp_err_t homer_config_init(homer_config_t *out_cfg);
esp_err_t homer_config_save(const homer_config_t *cfg);
void homer_config_get(homer_config_t *out_cfg);
void homer_serial_provisioning_start(homer_config_updated_cb_t on_updated);
void homer_serial_emit_status(const char *status, const char *message, const char *ip);

#ifdef __cplusplus
}
#endif
