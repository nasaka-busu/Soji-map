"""M5Stackから受け取った勤怠データを、CSVとFirestore(そうじマップ)に記録する
必要: pip install pyserial firebase-admin
Firestoreに送るには、サービスアカウントの鍵(serviceAccountKey.json)をこのファイルと同じフォルダに置く。
鍵がない・firebase-adminが未インストールのときは、これまで通りCSVだけに記録する。
"""
import csv
import os
import sys
import time
from datetime import date
from pathlib import Path

import serial
from serial.tools import list_ports

try:
    import firebase_admin
    from firebase_admin import credentials, firestore
except ImportError:
    firebase_admin = None

PORT = "COM3"  # 環境に合わせて変更 (Mac/Linuxは /dev/tty... )
BAUDRATE = 115200
CSV_PATH = Path(__file__).with_name("attendance.csv")
KEY_PATH = Path(__file__).with_name("serviceAccountKey.json")
POINTS = {"ATTENDANCE": 2, "LEAVE": 3}  # CSVのセルに足す値(アプリのポイントとは別)
NAMES = {"ATTENDANCE": "出勤", "LEAVE": "退勤"}
# セルの値: 2=出勤のみ, 3=退勤のみ, 5=出勤と退勤
ALREADY = {"ATTENDANCE": (2, 5), "LEAVE": (3, 5)}
# Firestoreの attendance/{日付_学生番号} に書くフィールド(時刻, ポイント反映済みフラグ)
FIELDS = {"ATTENDANCE": ("attendedAt", "attendedPointed"), "LEAVE": ("leftAt", "leftPointed")}


def date_label(day):
    """12月21日 -> "1221", 1月1日 -> "101" """
    return f"{day.month}{day.day:02d}"


def load():
    with open(CSV_PATH, newline="", encoding="utf-8-sig") as f:
        return list(csv.reader(f))


def save(rows):
    # 書き込み途中で止まってもファイルが壊れないように一時ファイルを使う
    tmp = CSV_PATH.with_suffix(".tmp")
    with open(tmp, "w", newline="", encoding="utf-8-sig") as f:
        csv.writer(f).writerows(rows)
    os.replace(tmp, CSV_PATH)


def record_csv(mode, number, day):
    rows = load()
    header = rows[0]

    row = next((r for r in rows[1:]
                if r and r[0].strip().isdigit() and int(r[0]) == number), None)
    if row is None:
        print(f"[CSV] 未登録の学生番号です: {number:02d}")
        return

    label = date_label(day)
    if label not in header:
        header.append(label)  # 新しい日付の列を追加
    col = header.index(label)

    for r in rows[1:]:
        r.extend([""] * (len(header) - len(r)))

    current = int(row[col] or 0)
    if current in ALREADY[mode]:
        print(f"[CSV] 学生番号{number:02d}は{NAMES[mode]}を記録済みです")
        return

    row[col] = str(current + POINTS[mode])
    save(rows)
    print(f"[CSV] {label} 学生番号{number:02d} {NAMES[mode]} +{POINTS[mode]} -> {row[col]}")


def init_firestore():
    """Firestoreに接続する。使えないときは None(CSVだけに記録する)"""
    if firebase_admin is None:
        print("firebase-admin が未インストールのため、CSVだけに記録します (pip install firebase-admin)")
        return None
    if not KEY_PATH.exists():
        print(f"{KEY_PATH.name} がないため、CSVだけに記録します")
        return None
    try:
        firebase_admin.initialize_app(credentials.Certificate(str(KEY_PATH)))
        return firestore.client()
    except Exception as e:
        print(f"Firestoreに接続できないため、CSVだけに記録します: {e}")
        return None


def record_firestore(db, mode, number, day, ts_ms):
    """Webアプリが読む attendance/{YYYY-MM-DD_学生番号} に記録する。ポイントはWeb側(管理画面)が反映する"""
    at_field, pointed_field = FIELDS[mode]
    ref = db.collection("attendance").document(f"{day.isoformat()}_{number}")
    snap = ref.get()
    if snap.exists and (snap.to_dict() or {}).get(at_field):
        print(f"[Firestore] 学生番号{number:02d}は{NAMES[mode]}を記録済みです")
        return
    ref.set({
        "date": day.isoformat(),
        "studentNo": number,
        at_field: ts_ms,
        pointed_field: False,
    }, merge=True)
    print(f"[Firestore] {day.isoformat()} 学生番号{number:02d} {NAMES[mode]}を送信しました")


def parse(line):
    """"ATTENDANCE,01" -> ("ATTENDANCE", 1)。それ以外の行はNone"""
    mode, _, code = line.strip().partition(",")
    code = code.strip()
    if mode in POINTS and 1 <= len(code) <= 2 and code.isdecimal() and int(code) >= 1:
        return mode, int(code)
    return None


def main():
    if not CSV_PATH.exists():
        sys.exit(f"CSVがありません: {CSV_PATH}")

    db = init_firestore()

    ser = serial.Serial()
    ser.port, ser.baudrate, ser.timeout = PORT, BAUDRATE, 1
    ser.dtr = ser.rts = False  # 接続時にM5Stackが再起動するのを防ぐ
    try:
        ser.open()
    except serial.SerialException as e:
        ports = ", ".join(p.device for p in list_ports.comports()) or "なし"
        sys.exit(f"{PORT}を開けません: {e}\n使えるポート: {ports}")

    print("受信待ち (終了: Ctrl+C)")
    pending = []  # 未保存のデータ(CSVとFirestoreを、それぞれ済んだかどうかで管理)
    csv_warned = fs_warned = False
    try:
        with ser:
            while True:
                raw = ser.readline()
                data = None
                if raw:
                    print("受信:", repr(raw))  # 確認用
                    data = parse(raw.decode("utf-8", errors="ignore"))
                    if data is None:
                        print("  -> 記録対象外の形式です")
                if data:
                    pending.append({
                        "mode": data[0], "number": data[1],
                        "day": date.today(), "ts": int(time.time() * 1000),
                        "csv": False, "fs": db is None,
                    })
                while pending:
                    item = pending[0]
                    try:
                        if not item["csv"]:
                            record_csv(item["mode"], item["number"], item["day"])
                            item["csv"] = True
                            csv_warned = False
                        if not item["fs"]:
                            record_firestore(db, item["mode"], item["number"], item["day"], item["ts"])
                            item["fs"] = True
                            fs_warned = False
                    except PermissionError:
                        if not csv_warned:
                            print("CSVをExcelなどで開いていたら閉じてください")
                            csv_warned = True
                        time.sleep(0.5)
                        break
                    except Exception as e:
                        if not fs_warned:
                            print(f"記録に失敗しました。再試行します: {e}")
                            fs_warned = True
                        time.sleep(2)
                        break
                    pending.pop(0)
    except KeyboardInterrupt:
        print("終了します")
    finally:
        if pending:
            print("未保存のデータ:", pending)


if __name__ == "__main__":
    main()