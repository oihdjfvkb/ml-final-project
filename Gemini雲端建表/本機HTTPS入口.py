"""Start the development website with the local HTTPS certificate."""

from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
LOCAL_DEPENDENCIES = HERE.parent.parent / "Gemini雲端建表_v1" / "部署測試依賴"
if LOCAL_DEPENDENCIES.is_dir():
    sys.path.insert(0, str(LOCAL_DEPENDENCIES))

certificate = HERE / ".local-https" / "localhost-cert.pem"
private_key = HERE / ".local-https" / "localhost-key.pem"
if not certificate.is_file() or not private_key.is_file():
    raise SystemExit("找不到本機 HTTPS 測試憑證或私密金鑰。")

from app import app

if __name__ == "__main__":
    app.run(
        host="127.0.0.1",
        port=5000,
        debug=False,
        use_reloader=False,
        ssl_context=(str(certificate), str(private_key)),
    )
