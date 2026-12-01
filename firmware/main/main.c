#include "esp_log.h"
#include "homer_audio.h"
#include "homer_config.h"
#include "homer_mww.h"
#include "homer_net.h"
#include "homer_ui.h"

static const char *TAG = "homer_main";

static void on_config_updated(const homer_config_t *cfg)
{
    ESP_LOGI(TAG, "Provisioning received; applying new Wi-Fi & Bridge config");
    homer_net_apply_config(cfg);
}

void app_main(void)
{
    ESP_LOGI(TAG, "Starting Homer ESP32-S3-BOX-3 Satellite v%s", HOMER_FW_VERSION);

    homer_config_t cfg;
    ESP_ERROR_CHECK(homer_config_init(&cfg));

    // Init Wi-Fi first while internal DMA SRAM is completely fresh
    homer_net_init(homer_audio_play_pcm, homer_audio_play_chime);
    homer_ui_init(homer_audio_trigger_manual_turn, homer_net_send_tile_action);
    if (homer_mww_init() != ESP_OK) {
        ESP_LOGW(TAG, "microWakeWord init failed; touch-to-talk still available");
    }
    homer_serial_provisioning_start(on_config_updated);
    homer_net_apply_config(&cfg);
    homer_audio_init();
}
