import { formatDateTimeAsMoment } from "@/utils/directories";
import { formatDuration, numberWithCommas } from "@/utils/numbers";

/**
 * Format the output TPS to a string
 * @param {number} outputTps - output TPS
 * @returns {string}
 */
function formatTps(outputTps) {
  try {
    return outputTps < 1000
      ? outputTps.toFixed(2)
      : numberWithCommas(outputTps.toFixed(0));
  } catch {
    return "";
  }
}

/**
 * Build the metrics string for a given metrics object, from what is known
 * - Model name
 * - Duration and output TPS
 * - Timestamp
 * @param {{duration?: number, outputTps?: number, model?: string, timestamp?: number}} metrics
 * @returns {string} empty when nothing is known
 */
export function buildMetricsString(metrics) {
  const speed = metrics?.outputTps
    ? ` (${formatTps(metrics.outputTps)} tok/s)`
    : "";
  return [
    metrics?.model,
    metrics?.duration ? `${formatDuration(metrics.duration)}${speed}` : "",
    metrics?.timestamp
      ? formatDateTimeAsMoment(metrics.timestamp, "MMM D, h:mm A")
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
