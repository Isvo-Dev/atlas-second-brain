/** Text with the signs written out that a person cannot see, such as hidden words. */
export function visible(text) {
  return String(text ?? "").replace(
    /(?<=[\p{Extended_Pictographic}0-9#*])\uFE0F|(?<=\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]?)\u200D(?=\p{Extended_Pictographic})|\r(?=\n)|([^\P{C}\n\r\t]|[\p{Zl}\p{Zp}\u2800]|\p{Default_Ignorable_Code_Point})/gu,
    (sign, hidden) =>
      hidden ? `\\u{${sign.codePointAt(0).toString(16)}}` : sign
  );
}
