/** Settings most people never need. Opens by itself when a field in it needs a fix. */
export default function More({ children }) {
  return (
    <details
      className="atlas-details atlas-ws-more"
      onInvalidCapture={(e) => {
        e.currentTarget.open = true;
      }}
    >
      <summary>More</summary>
      {children}
    </details>
  );
}
