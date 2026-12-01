idf_component_register(
    SRCS
        "main.c"
        "homer_config.c"
        "homer_ui.c"
        "homer_net.c"
        "homer_audio.c"
    INCLUDE_DIRS "."
    REQUIRES
        nvs_flash
        esp_wifi
        esp_event
        esp_netif
        json
        driver
        esp_timer
)
