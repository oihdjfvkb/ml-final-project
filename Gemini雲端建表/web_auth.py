import json
import sys
from pathlib import Path
from urllib.request import Request, urlopen

from google.auth.transport.requests import Request as GoogleAuthRequest
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import Flow

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "功能模組"))

from cloud import MANAGEMENT_SCOPES, SCRIPT_SCOPES

WEB_CLIENT_FILE = HERE / "oauth-web.json"
TOKEN_DIR = HERE / "tokens"
WEB_SCOPES = MANAGEMENT_SCOPES + SCRIPT_SCOPES + ["openid"]  

def _build_flow(redirect_uri: str, state: str = None) -> Flow:
    if not WEB_CLIENT_FILE.is_file():
        raise FileNotFoundError("找不到 oauth-web.json，請確認已放入專案根目錄")
    client_config = json.loads(WEB_CLIENT_FILE.read_text(encoding="utf-8-sig"))
    return Flow.from_client_config(
        client_config,
        scopes=WEB_SCOPES,
        state=state,
        redirect_uri=redirect_uri,
    )


def get_google_login_url(redirect_uri: str) -> tuple[str, str]:
    flow = _build_flow(redirect_uri)
    auth_url, state = flow.authorization_url(
        access_type="offline",
        include_granted_scopes="true",
        prompt="consent",
    )
    return auth_url, state, getattr(flow, "code_verifier", None)


def complete_google_login(
    redirect_uri: str,
    authorization_response: str,
    state: str,
    code_verifier: str | None = None,
) -> dict:
    flow = _build_flow(redirect_uri, state=state)

    if code_verifier:
        flow.code_verifier = code_verifier
    flow.fetch_token(authorization_response=authorization_response)
    creds = flow.credentials

    req = Request(
        "https://openidconnect.googleapis.com/v1/userinfo",
        headers={"Authorization": f"Bearer {creds.token}"},
    )
    with urlopen(req, timeout=20) as resp:
        profile = json.loads(resp.read().decode("utf-8"))

    user_id = profile["sub"]
    TOKEN_DIR.mkdir(parents=True, exist_ok=True)
    (TOKEN_DIR / f"{user_id}.json").write_text(creds.to_json(), encoding="utf-8")

    return {
        "user_id": user_id,
        "email": profile.get("email", ""),
        "name": profile.get("name", profile.get("email", "使用者")),
    }


def get_user_authorization(user_id: str) -> tuple[str, str]:
    token_path = TOKEN_DIR / f"{user_id}.json"
    if not token_path.is_file():
        raise ValueError("找不到登入憑證，請重新點擊「使用 Google 登入」")

    creds = Credentials.from_authorized_user_file(str(token_path), WEB_SCOPES)
    if creds.expired and creds.refresh_token:
        creds.refresh(GoogleAuthRequest())
        token_path.write_text(creds.to_json(), encoding="utf-8")

    return creds.token, creds.token