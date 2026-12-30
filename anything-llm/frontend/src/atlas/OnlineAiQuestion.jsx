import React, { useState } from "react";
import { sentOnline, VOICE_ONLINE } from "./modelChoice.mjs";
import "./composer.css";

/**
 * Says what goes to OpenAI, and asks for a yes. While online AI is off, the yes
 * turns it on. Until then nothing leaves the computer.
 * @param {boolean} props.off - online AI is off
 * @param {boolean} props.inChat - asked inside a chat, not in Settings
 * @param {string} props.service - the online service that answers
 * @param {(() => void)|null} props.onNewChat - leaves this chat out of it
 */
export default function OnlineAiQuestion({
  off = true,
  inChat = false,
  service = "openai",
  onYes,
  onNewChat = null,
  onCancel,
}) {
  const [busy, setBusy] = useState(false);
  const run = (action) => async () => {
    setBusy(true);
    await action();
    setBusy(false);
  };
  const name = ["openai", "litellm"].includes(service)
    ? "OpenAI"
    : `the online model (${service})`;
  const sent = sentOnline(inChat ? "this chat" : "the chat");
  return (
    <div
      className="atlas-download-question"
      role="group"
      aria-label="Online AI"
      data-testid="atlas-online-question"
    >
      <p role="status">
        {off
          ? `Online AI is off. If you turn it on, OpenAI gets ${sent}. The passages can come from your notes. The switch counts for all online AI services in Atlas, also for voice. ${VOICE_ONLINE} You can turn it off again in Settings, Privacy and backup.`
          : `If ${name} answers in this chat, it gets ${sent}. The passages can come from your notes.`}
      </p>
      <button
        type="button"
        className="atlas-btn"
        data-testid="atlas-online-cancel"
        autoFocus
        onClick={onCancel}
      >
        Cancel
      </button>
      {onNewChat && (
        <button
          type="button"
          className="atlas-btn"
          data-testid="atlas-online-new-chat"
          disabled={busy}
          onClick={run(onNewChat)}
        >
          Start a new chat instead
        </button>
      )}
      <button
        type="button"
        className="atlas-btn atlas-btn-primary"
        data-testid="atlas-online-yes"
        disabled={busy}
        onClick={run(onYes)}
      >
        {off ? "Yes, turn on online AI" : "Continue in this chat"}
      </button>
    </div>
  );
}
