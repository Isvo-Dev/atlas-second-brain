export const STOPPED_HIDDEN =
  "Dictation stopped, because the window was hidden. Your words are in the message box.";

/**
 * Whether dictated words are sent by themselves. A recording can outlive its button: voice was turned on, the window was hidden, or another chat was
 * opened. Then they are only kept: in the message box, or in the draft of their own chat, where that chat's sendCommand puts them.
 * @param {{gone: boolean, from: string, now: string, autoSubmit: boolean}} state - from and now are page addresses
 */
export const mayAutoSubmit = ({ gone, from, now, autoSubmit }) =>
  autoSubmit && !gone && from === now;
