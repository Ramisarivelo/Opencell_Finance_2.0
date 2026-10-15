"""Point d'entrée Streamlit : ``streamlit run app.py``.

Toute l'interface vit dans ``opencell/ui`` ; ce fichier ne fait que la lancer.
"""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))

from opencell.ui.app import run  # noqa: E402

run()
