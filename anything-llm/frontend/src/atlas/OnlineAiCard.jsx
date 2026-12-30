import React from "react";
import { sentOnline, VOICE_ONLINE } from "./modelChoice.mjs";
import "./settings.css";

/**
 * The one switch for online AI. The server enforces it, see
 * server/utils/atlas/onlineAi.js. The switch itself is the child.
 */
export default function OnlineAiCard({ on, known, children }) {
  return (
    <section
      className="atlas-card"
      aria-labelledby="atlas-online-ai-title"
      data-testid="atlas-online-ai-card"
    >
      <div className="atlas-card-header">
        <div>
          <h2 id="atlas-online-ai-title" className="atlas-card-title">
            Online AI
          </h2>
          <p
            className="atlas-card-desc"
            role="status"
            data-testid="atlas-online-ai-state"
          >
            {!known
              ? "Atlas could not read this setting. Reload the page to try again."
              : on
                ? `On. An online model that you choose for answers gets ${sentOnline()}. The passages can come from your notes.`
                : "Off. Atlas sends no text to an AI service outside this computer. The microphone and Listen use only this computer."}
          </p>
        </div>
        {children}
      </div>
      {known && !on && (
        <p className="atlas-help">
          If you turn it on, an online model that you choose for answers gets{" "}
          {sentOnline()}. The passages can come from your notes. Online search,
          voice, transcription and image services get the text or sound they
          work on. {VOICE_ONLINE}
        </p>
      )}
      <details className="atlas-details" data-testid="atlas-online-ai-limits">
        <summary>What this switch does not stop</summary>
        <ul className="atlas-set-list">
          <li>
            Web pages and videos that you add by link, and web search. They are
            not AI services, but the site sees the link or the search words.
          </li>
          <li>
            Tools and connections that you give the agent, such as mail or an
            outside address.
          </li>
          <li>
            Outside apps that you let read a workspace, further down here.
          </li>
          <li>Search storage at an online address.</li>
          <li>
            What was already sent when you turn it off. An answer that is being
            written goes on to its end.
          </li>
          <li>
            A program on this computer that passes text on by itself. Atlas
            cannot see that.
          </li>
        </ul>
      </details>
    </section>
  );
}
