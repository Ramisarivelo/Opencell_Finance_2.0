"""Erreurs explicites du connecteur Pennylane."""


HTTP_USER_MESSAGES = {
    400: "Requête ou filtre Pennylane invalide.",
    401: "Token Pennylane absent, expiré ou invalide.",
    403: "Scope API ou accès à la société Pennylane insuffisant.",
    404: "Ressource Pennylane inexistante.",
    409: "Conflit ou doublon distant dans Pennylane.",
    429: "Limite API Pennylane atteinte ; réessayez plus tard.",
}


def http_user_message(status_code: int) -> str:
    """Retourne un message sans détail sensible adapté à l'utilisateur."""
    if status_code >= 500:
        return "Incident temporaire du service Pennylane."
    return HTTP_USER_MESSAGES.get(status_code, "Erreur API Pennylane.")


class PennylaneError(Exception):
    """Erreur de base du connecteur."""


class PennylaneConfigurationError(PennylaneError, ValueError):
    """Configuration absente ou incohérente."""


class PennylanePermissionError(PennylaneError, PermissionError):
    """Opération interdite par le mode courant ou les droits API."""


class PennylaneAPIError(PennylaneError):
    """Réponse HTTP Pennylane invalide ou non réussie."""

    def __init__(self, message: str, *, status_code: int | None = None,
                 endpoint: str | None = None, response_body: str = "", request_id: str | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.endpoint = endpoint
        self.response_body = response_body
        self.request_id = request_id
        self.user_message = http_user_message(status_code) if status_code is not None else "Erreur réseau Pennylane."
