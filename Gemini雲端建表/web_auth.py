import json
import sys
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit
from urllib.request import Request, urlopen

from google.auth.transport.requests import Request as GoogleAuthRequest
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import Flow

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "功能模組"))

from cloud import MANAGEMENT_SCOPES, SCRIPT_SCOPES

WEB_CLIENT_FILE = HERE / "oauth-web.json"
TOKEN_DIR = HERE / "tokens"
ALLOWED_EMAILS_FILE = HERE / "allowed-emails.local.txt"
IDENTITY_SCOPES = ["openid", "https://www.googleapis.com/auth/userinfo.email"]
WEB_SCOPES = list(dict.fromkeys(MANAGEMENT_SCOPES + SCRIPT_SCOPES + IDENTITY_SCOPES))


class WebsiteAccessDenied(Exception):
    pass


class GoogleAccountMismatch(WebsiteAccessDenied):
    pass


def is_allowed_email(email: str) -> bool:
    if not isinstance(email, str) or not email.strip():
        return False
    try:
        lines = ALLOWED_EMAILS_FILE.read_text(encoding="utf-8-sig").splitlines()
    except (OSError, UnicodeError):
        return False
    allowed = {line.strip().casefold() for line in lines if not line.lstrip().startswith("#")}
    return email.strip().casefold() in allowed

def _read_web_client_config():
    if not WEB_CLIENT_FILE.is_file():
        raise FileNotFoundError("找不到 oauth-web.json，請確認已放入專案根目錄")
    return json.loads(WEB_CLIENT_FILE.read_text(encoding="utf-8-sig"))


def configured_local_callback(redirect_uri: str) -> str:
    uri = urlsplit(redirect_uri)
    if uri.scheme != "https" or uri.hostname not in ("localhost", "127.0.0.1"):
        return redirect_uri
    registered = _read_web_client_config().get("web", {}).get("redirect_uris", [])
    if redirect_uri in registered:
        return redirect_uri
    alias = "localhost" if uri.hostname == "127.0.0.1" else "127.0.0.1"
    port = f":{uri.port}" if uri.port is not None else ""
    candidate = urlunsplit(uri._replace(netloc=alias + port))
    return candidate if candidate in registered else redirect_uri


def _build_flow(redirect_uri: str, state: str = None, *, scopes: list[str]) -> Flow:
    return Flow.from_client_config(
        _read_web_client_config(),
        scopes=scopes,
        state=state,
        redirect_uri=redirect_uri,
    )


def get_google_login_url(redirect_uri: str, *, verified_user: dict | None = None) -> tuple[str, str, str | None]:
    scopes = WEB_SCOPES if verified_user else IDENTITY_SCOPES
    flow = _build_flow(redirect_uri, scopes=scopes)
    if verified_user:
        auth_url, state = flow.authorization_url(
            access_type="offline", prompt="consent", login_hint=verified_user["user_id"],
        )
    else:
        auth_url, state = flow.authorization_url(access_type="online", prompt="select_account")
    return auth_url, state, getattr(flow, "code_verifier", None)


def _google_profile(token: str) -> dict:
    request = Request(
        "https://openidconnect.googleapis.com/v1/userinfo",
        headers={"Authorization": f"Bearer {token}"},
    )
    with urlopen(request, timeout=20) as response:
        return json.load(response)


def complete_google_login(
    redirect_uri: str,
    authorization_response: str,
    state: str,
    code_verifier: str | None = None,
    *,
    verified_user: dict | None = None,
) -> dict:
    scopes = WEB_SCOPES if verified_user else IDENTITY_SCOPES
    flow = _build_flow(redirect_uri, state=state, scopes=scopes)

    if code_verifier:
        flow.code_verifier = code_verifier
    flow.fetch_token(authorization_response=authorization_response)
    creds = flow.credentials

    profile = _google_profile(creds.token)
    email = profile.get("email")
    if profile.get("email_verified") is not True or not isinstance(email, str) or not email.strip():
        raise WebsiteAccessDenied()

    user_id = profile["sub"]
    email = email.strip().casefold()
    if verified_user:
        if user_id != verified_user["user_id"] or email != verified_user["email"]:
            raise GoogleAccountMismatch()
    if not is_allowed_email(email):
        raise WebsiteAccessDenied()
    if verified_user:
        TOKEN_DIR.mkdir(parents=True, exist_ok=True)
        (TOKEN_DIR / f"{user_id}.json").write_text(creds.to_json(), encoding="utf-8")

    return {
        "user_id": user_id,
        "email": email,
        "name": profile.get("name", profile.get("email", "使用者")),
    }


def get_user_authorization(user_id: str, *, expected_email: str = "") -> tuple[str, str]:
    token_path = TOKEN_DIR / f"{user_id}.json"
    if not token_path.is_file():
        raise ValueError("找不到登入憑證，請重新點擊「使用 Google 登入」")

    creds = Credentials.from_authorized_user_file(str(token_path), WEB_SCOPES)
    refreshed = creds.expired and bool(creds.refresh_token)
    if refreshed:
        creds.refresh(GoogleAuthRequest())
    if expected_email:
        profile = _google_profile(creds.token)
        email = profile.get("email", "")
        if (profile.get("sub") != user_id or profile.get("email_verified") is not True
                or not isinstance(email, str) or email.strip().casefold() != expected_email.strip().casefold()):
            raise ValueError(f"Google 授權帳號與網站登入帳號不符。請重新登入並選擇 {expected_email}，再回到這個任務。")
    if refreshed:
        token_path.write_text(creds.to_json(), encoding="utf-8")

    return creds.token, creds.token
