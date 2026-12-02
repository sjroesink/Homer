"""Config flow for Homer Voice Assistant."""

from __future__ import annotations

import asyncio
import logging
from typing import Any

import aiohttp
import voluptuous as vol

from homeassistant.config_entries import (
    ConfigEntry,
    ConfigFlow,
    ConfigFlowResult,
    OptionsFlow,
)
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .const import (
    CONF_API_TOKEN,
    CONF_NAME,
    CONF_URL,
    DEFAULT_NAME,
    DEFAULT_URL,
    DOMAIN,
)

_LOGGER = logging.getLogger(__name__)


def _normalize_url(raw: str) -> str:
    url = raw.strip().rstrip("/")
    if url and not url.startswith(("http://", "https://")):
        url = f"http://{url}"
    return url


async def _validate_connection(
    hass: HomeAssistant, url: str, api_token: str = ""
) -> dict[str, Any]:
    """Check that Homer responds on /api/health."""
    session = async_get_clientsession(hass)
    headers: dict[str, str] = {}
    if api_token.strip():
        headers["Authorization"] = f"Bearer {api_token.strip()}"

    async with asyncio.timeout(8):
        async with session.get(f"{url}/api/health", headers=headers) as resp:
            if resp.status == 401:
                raise PermissionError("invalid_auth")
            if resp.status >= 400:
                raise ConnectionError(f"HTTP {resp.status}")
            data = await resp.json()
            if not isinstance(data, dict) or not data.get("ok"):
                raise ConnectionError("Unexpected response from Homer")
            return data


class HomerConfigFlow(ConfigFlow, domain=DOMAIN):
    """Handle a config flow for Homer."""

    VERSION = 1

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Handle the initial setup step."""
        errors: dict[str, str] = {}

        if user_input is not None:
            url = _normalize_url(str(user_input.get(CONF_URL, "")))
            api_token = str(user_input.get(CONF_API_TOKEN, "")).strip()
            name = str(user_input.get(CONF_NAME, DEFAULT_NAME)).strip() or DEFAULT_NAME

            try:
                await _validate_connection(self.hass, url, api_token)
            except PermissionError:
                errors["base"] = "invalid_auth"
            except (aiohttp.ClientError, TimeoutError, ConnectionError) as err:
                _LOGGER.debug("Cannot connect to Homer at %s: %s", url, err)
                errors["base"] = "cannot_connect"
            except Exception:  # noqa: BLE001
                _LOGGER.exception("Unexpected error validating Homer connection")
                errors["base"] = "unknown"
            else:
                await self.async_set_unique_id(url.lower())
                self._abort_if_unique_id_configured()
                return self.async_create_entry(
                    title=name,
                    data={
                        CONF_URL: url,
                        CONF_API_TOKEN: api_token,
                    },
                )

        default_url = (
            user_input.get(CONF_URL, DEFAULT_URL) if user_input else DEFAULT_URL
        )
        default_name = (
            user_input.get(CONF_NAME, DEFAULT_NAME) if user_input else DEFAULT_NAME
        )
        default_token = user_input.get(CONF_API_TOKEN, "") if user_input else ""

        schema = vol.Schema(
            {
                vol.Required(CONF_NAME, default=default_name): str,
                vol.Required(CONF_URL, default=default_url): str,
                vol.Optional(CONF_API_TOKEN, default=default_token): str,
            }
        )
        return self.async_show_form(step_id="user", data_schema=schema, errors=errors)

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> OptionsFlow:
        """Return the options flow handler."""
        return HomerOptionsFlow(config_entry)


class HomerOptionsFlow(OptionsFlow):
    """Handle Homer integration options."""

    def __init__(self, config_entry: ConfigEntry) -> None:
        self._entry = config_entry

    async def async_step_init(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Update Homer URL or API token."""
        errors: dict[str, str] = {}
        current_url = self._entry.options.get(
            CONF_URL, self._entry.data.get(CONF_URL, DEFAULT_URL)
        )
        current_token = self._entry.options.get(
            CONF_API_TOKEN, self._entry.data.get(CONF_API_TOKEN, "")
        )

        if user_input is not None:
            url = _normalize_url(str(user_input.get(CONF_URL, "")))
            api_token = str(user_input.get(CONF_API_TOKEN, "")).strip()
            try:
                await _validate_connection(self.hass, url, api_token)
            except PermissionError:
                errors["base"] = "invalid_auth"
            except (aiohttp.ClientError, TimeoutError, ConnectionError):
                errors["base"] = "cannot_connect"
            except Exception:  # noqa: BLE001
                errors["base"] = "unknown"
            else:
                return self.async_create_entry(
                    title="",
                    data={
                        CONF_URL: url,
                        CONF_API_TOKEN: api_token,
                    },
                )

        schema = vol.Schema(
            {
                vol.Required(CONF_URL, default=current_url): str,
                vol.Optional(CONF_API_TOKEN, default=current_token): str,
            }
        )
        return self.async_show_form(step_id="init", data_schema=schema, errors=errors)
