#include "esp_heap_caps.h"
#include "esp_log.h"
#include "homer_audio.h"
#include "homer_config.h"
#include "homer_dock.h"
#include "homer_mww.h"
#include "homer_net.h"
#include "homer_ui.h"

static const char *TAG = "homer_main";

static void log_heap(const char *stage)
{
    ESP_LOGI(
        TAG,
        "[%s] free internal=%u B, psram=%u B",
        stage,
        (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT),
        (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)
    );
}

static void on_config_updated(const homer_config_t *cfg)
{
    ESP_LOGI(TAG, "Provisioning received; applying new Wi-Fi & Bridge config");
    homer_net_apply_config(cfg);
}

void app_main(void)
{
    ESP_LOGI(TAG, "Starting Homer ESP32-S3-BOX-3 Satellite v%s", HOMER_FW_VERSION);
    log_heap("boot");

    homer_config_t cfg;
    ESP_ERROR_CHECK(homer_config_init(&cfg));

    // Init Wi-Fi first while internal DMA SRAM is completely fresh
    homer_net_init(homer_audio_play_pcm, homer_audio_play_chime);
    log_heap("after_net");

    homer_ui_init(homer_audio_trigger_manual_turn, homer_net_send_tile_action);
    log_heap("after_ui");

    // Detect Sensor Dock before Bridge connect so hello reports accurate capabilities
    homer_dock_init();
    log_heap("after_dock");

    if (homer_mww_init() != ESP_OK) {
        ESP_LOGW(TAG, "microWakeWord init failed; touch-to-talk still available");
    }
    log_heap("after_mww");

    homer_serial_provisioning_start(on_config_updated);
    homer_net_apply_config(&cfg);
    homer_audio_init();
    log_heap("ready");
}
