"""Homer Conversation Agent entity for Home Assistant Assist."""

from __future__ import annotations

import asyncio
import logging
from typing import Literal

import aiohttp

from homeassistant.components import conversation
from homeassistant.components.conversation import (
    ConversationEntity,
    ConversationEntityFeature,
    ConversationInput,
    ConversationResult,
)
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import MATCH_ALL
from homeassistant.core import HomeAssistant
from homeassistant.helpers import intent
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import (
    CONF_API_TOKEN,
    CONF_URL,
    DEFAULT_TIMEOUT,
    DEFAULT_URL,
)

_LOGGER = logging.getLogger(__name__)


async def async_setup_entry(
    hass: HomeAssistant,
    config_entry: ConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up Homer conversation entity from a config entry."""
    async_add_entities([HomerConversationEntity(config_entry)])


class HomerConversationEntity(ConversationEntity):
    """Home Assistant Assist conversation agent backed by Homer."""

    _attr_has_entity_name = False
    _attr_supported_features = ConversationEntityFeature.CONTROL

    def __init__(self, entry: ConfigEntry) -> None:
        """Initialize the Homer conversation agent."""
        self._entry = entry
        self._attr_unique_id = entry.entry_id
        self._attr_name = entry.title or "Homer"

    @property
    def supported_languages(self) -> list[str] | Literal["*"]:
        """Support all languages configured in Home Assistant Assist."""
        return MATCH_ALL

    def _get_url(self) -> str:
        raw = self._entry.options.get(
            CONF_URL, self._entry.data.get(CONF_URL, DEFAULT_URL)
        )
        return str(raw).strip().rstrip("/")

    def _get_token(self) -> str:
        raw = self._entry.options.get(
            CONF_API_TOKEN, self._entry.data.get(CONF_API_TOKEN, "")
        )
        return str(raw).strip()

    async def async_process(self, user_input: ConversationInput) -> ConversationResult:
        """Forward a Home Assistant Assist utterance to Homer's /api/assist endpoint."""
        url = f"{self._get_url()}/api/assist"
        headers: dict[str, str] = {"Content-Type": "application/json"}
        token = self._get_token()
        if token:
            headers["Authorization"] = f"Bearer {token}"

        payload = {
            "text": user_input.text,
            "language": user_input.language,
            "conversationId": user_input.conversation_id,
            "deviceId": user_input.device_id,
        }

        is_nl = (user_input.language or "").lower().startswith("nl")
        intent_response = intent.IntentResponse(language=user_input.language)
        conversation_id = user_input.conversation_id

        try:
            session = async_get_clientsession(self.hass)
            async with asyncio.timeout(DEFAULT_TIMEOUT):
                async with session.post(url, json=payload, headers=headers) as resp:
                    if resp.status == 401:
                        speech = (
                            "Homer API-token is ongeldig."
                            if is_nl
                            else "Homer API token is invalid."
                        )
                        intent_response.async_set_error(
                            intent.IntentResponseErrorCode.FAILED_TO_HANDLE, speech
                        )
                        return ConversationResult(
                            response=intent_response,
                            conversation_id=conversation_id,
                        )
                    if resp.status >= 400:
                        body = await resp.text()
                        _LOGGER.warning(
                            "Homer /api/assist returned HTTP %s: %s",
                            resp.status,
                            body[:200],
                        )
                        speech = (
                            "Homer kon het commando niet verwerken."
                            if is_nl
                            else "Homer could not process the command."
                        )
                        intent_response.async_set_error(
                            intent.IntentResponseErrorCode.FAILED_TO_HANDLE, speech
                        )
                        return ConversationResult(
                            response=intent_response,
                            conversation_id=conversation_id,
                        )
                    data = await resp.json()
        except (aiohttp.ClientError, TimeoutError) as err:
            _LOGGER.warning("Failed to reach Homer at %s: %s", url, err)
            speech = (
                "Homer is momenteel niet bereikbaar."
                if is_nl
                else "Homer is currently unreachable."
            )
            intent_response.async_set_error(
                intent.IntentResponseErrorCode.FAILED_TO_HANDLE, speech
            )
            return ConversationResult(
                response=intent_response,
                conversation_id=conversation_id,
            )

        speech = str(data.get("responseText") or "").strip()
        if not speech:
            speech = "Klaar" if is_nl else "Done"

        conversation_id = data.get("conversationId") or conversation_id
        intent_response.async_set_speech(speech)

        return ConversationResult(
            response=intent_response,
            conversation_id=conversation_id,
        )
