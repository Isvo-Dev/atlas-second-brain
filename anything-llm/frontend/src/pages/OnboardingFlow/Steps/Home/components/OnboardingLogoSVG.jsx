import AtlasMark from "@/atlas/AtlasMark";

/** The large, faint Atlas mark behind the welcome title. */
export function OnboardingLogoSVG() {
  return (
    <div className="text-white light:text-slate-400 opacity-20">
      <AtlasMark size={420} />
    </div>
  );
}
