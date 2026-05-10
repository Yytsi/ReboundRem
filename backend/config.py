import os
from dotenv import load_dotenv

load_dotenv()


def _required(name: str) -> str:
    val = os.getenv(name)
    if not val:
        raise RuntimeError(
            f"Missing required env var: {name}. "
            f"Set it in backend/.env (see backend/env.example)."
        )
    return val


GPU_SERVER_URL = _required("GPU_SERVER_URL")


def llm_base_url() -> str:
    return _required("LLM_BASE_URL")


def llm_api_key() -> str:
    return _required("LLM_API_KEY")


def llm_model() -> str:
    return _required("LLM_MODEL")


def llm_image_model() -> str:
    return _required("LLM_IMAGE_MODEL")
