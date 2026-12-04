FROM espressif/idf:v5.3.2 AS fw-builder

WORKDIR /project
COPY CMakeLists.txt partitions.csv sdkconfig.defaults ./
COPY main/ main/

RUN . /opt/esp/idf/export.sh \
 && idf.py set-target esp32s3 \
 && idf.py build \
 && mkdir -p /out \
 && EXTRA_ARGS="" \
 && if [ -f build/srmodels/srmodels.bin ]; then \
      MODEL_OFFSET=$(python3 -c "import json; p=json.load(open('build/flasher_args.json')); print(next((k for k,v in p['flash_files'].items() if 'srmodels' in v), ''))"); \
      if [ -n "$MODEL_OFFSET" ]; then EXTRA_ARGS="$MODEL_OFFSET build/srmodels/srmodels.bin"; fi; \
    fi \
 && esptool.py --chip esp32s3 merge_bin -o /out/homer-box3-merged.bin \
      --flash_mode dio --flash_freq 80m --flash_size 16MB \
      0x0 build/bootloader/bootloader.bin \
      0x8000 build/partition_table/partition-table.bin \
      0x10000 build/homer_box3.bin \
      $EXTRA_ARGS \
 && BIN_SIZE=$(wc -c < /out/homer-box3-merged.bin | tr -d ' ') \
 && BUILT_AT=$(date -u +"%Y-%m-%dT%H:%M:%SZ") \
 && printf '{\n  "name": "Homer ESP32-S3-BOX-3 Satellite",\n  "version": "0.3.10",\n  "chipFamily": "ESP32-S3",\n  "board": "esp32-s3-box-3",\n  "builtAt": "%s",\n  "available": true,\n  "parts": [\n    {\n      "path": "homer-box3-merged.bin",\n      "offset": 0,\n      "size": %s\n    }\n  ]\n}\n' "$BUILT_AT" "$BIN_SIZE" > /out/manifest.json

FROM scratch AS export
COPY --from=fw-builder /out/ /
