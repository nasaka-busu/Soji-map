#include <Arduino.h>
#include <M5Unified.h>
#include <M5ModuleQRCode.h>

M5ModuleQRCode module_qrcode;

bool is_scanning = false;
bool attendance_mode = true; // true：出席、false：退勤

// スキャン開始
void startScan()
{
    // 前回の読み残しを捨てる
    while (Serial1.available()) Serial1.read();
    module_qrcode.update();
    if (module_qrcode.available()) module_qrcode.getScanResult();

    module_qrcode.startDecode();
    is_scanning = true;

    M5.Display.setTextColor(TFT_WHITE);
    M5.Display.println("Scanning ON");
}

// スキャン停止
void stopScan()
{
    module_qrcode.stopDecode();
    is_scanning = false;

    M5.Display.setTextColor(TFT_WHITE);
    M5.Display.println("Scanning OFF");
}

void setup()
{
    M5.begin();

    M5.Display.setFont(&fonts::efontCN_16);
    M5.Display.setTextScroll(true);

    // PCとの通信
    Serial.begin(115200);

    // QRコードリーダーの設定
    auto cfg = module_qrcode.getConfig();
    cfg.pin_tx = 12;
    cfg.pin_rx = 34;
    cfg.baudrate = 115200;
    cfg.serial = &Serial1;
    module_qrcode.setConfig(cfg);

    // QRコードリーダーの初期化
    while (!module_qrcode.begin()) {
        M5.Display.setTextColor(TFT_RED);
        M5.Display.println("Init module failed...");
        delay(1000);
    }

    module_qrcode.setFillLightMode(QRCodeM14::FILL_LIGHT_ON_DECODE);
    module_qrcode.setPosLightMode(QRCodeM14::POS_LIGHT_ON_DECODE);
    module_qrcode.setTriggerMode(QRCodeM14::TRIGGER_MODE_KEY);

    module_qrcode.stopDecode();

    M5.Display.setTextColor(TFT_WHITE);
    M5.Display.println("System Ready");
    M5.Display.println("A: Attendance + Scan");
    M5.Display.println("B: Leave + Scan");
    M5.Display.println("C: Scan OFF");
    M5.Display.println("Mode: Attendance");
}

void loop()
{
    M5.update();

    // Aボタン：出席モード
    if (M5.BtnA.wasClicked()) {
        attendance_mode = true;

        M5.Display.setTextColor(TFT_GREEN);
        M5.Display.println("Mode: Attendance (+2)");
        startScan();
    }

    // Bボタン：退勤モード
    if (M5.BtnB.wasClicked()) {
        attendance_mode = false;

        M5.Display.setTextColor(TFT_CYAN);
        M5.Display.println("Mode: Leave (+3)");
        startScan();
    }

    // Cボタン：読み取り停止
    if (M5.BtnC.wasClicked()) {
        stopScan();
    }

    // QRコードリーダー更新
    module_qrcode.update();

    // QRコード読み取り結果
    if (is_scanning && module_qrcode.available()) {

        auto result = module_qrcode.getScanResult();

        M5.Display.setTextColor(TFT_YELLOW);
        M5.Display.println("Get code:");
        M5.Display.println(result.c_str());

        // PCへ送信するデータ
        if (attendance_mode) {
            Serial.print("ATTENDANCE,");
        } else {
            Serial.print("LEAVE,");
        }
        Serial.println(result.c_str());

        // 1回読み取ったらスキャン終了
        stopScan();
    }
}
