"""Lanceur Windows de l'application Opencell (exécutable PyInstaller).

Démarre le serveur Streamlit sur un port local libre, puis ouvre le navigateur
dès que l'application répond. Fermer la fenêtre de console arrête l'application.
"""
import os
import socket
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path


def bundle_root() -> Path:
    """Dossier des fichiers embarqués (``_internal`` une fois compilé)."""
    if getattr(sys, "frozen", False):
        return Path(sys._MEIPASS)
    return Path(__file__).resolve().parents[1]


def free_port(preferred: int = 8501) -> int:
    for port in (preferred, 0):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            try:
                sock.bind(("127.0.0.1", port))
                return sock.getsockname()[1]
            except OSError:
                continue
    raise RuntimeError("Aucun port local disponible.")


def open_when_ready(url: str, timeout: float = 90.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url + "/_stcore/health", timeout=2) as response:
                if response.status == 200:
                    webbrowser.open(url)
                    return
        except OSError:
            time.sleep(0.5)
    print(f"L'application ne répond pas encore. Ouvrez manuellement {url}")


def main() -> None:
    root = bundle_root()
    # Streamlit lit .streamlit/config.toml et sert static/ depuis ce dossier.
    os.chdir(root)
    if getattr(sys, "frozen", False):
        # La configuration Power BI (.env) se place à côté de l'exécutable.
        os.environ.setdefault("OPENCELL_CONFIG_FILE", str(Path(sys.executable).parent / ".env"))
    os.environ.setdefault("STREAMLIT_BROWSER_GATHER_USAGE_STATS", "false")
    port = free_port()
    url = f"http://127.0.0.1:{port}"
    print("Opencell · Facturation prévisionnelle")
    print(f"Application disponible sur {url}")
    print("Fermez cette fenêtre pour arrêter l'application.")
    threading.Thread(target=open_when_ready, args=(url,), daemon=True).start()
    sys.argv = ["streamlit", "run", str(root / "app.py"),
                "--global.developmentMode=false", "--server.headless=true",
                "--server.address=127.0.0.1", f"--server.port={port}"]
    from streamlit.web.cli import main as streamlit_main
    raise SystemExit(streamlit_main())


if __name__ == "__main__":
    main()
