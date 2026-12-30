import { createContext, useEffect, useState } from "react";
import System from "./models/system";
import { ATLAS_ICON } from "./utils/constants";

export const REFETCH_LOGO_EVENT = "refetch-logo";

export const LogoContext = createContext();

export function LogoProvider({ children }) {
  const [logo, setLogo] = useState("");
  const [loginLogo, setLoginLogo] = useState("");
  const [isCustomLogo, setIsCustomLogo] = useState(false);

  async function fetchInstanceLogo() {
    const { isCustomLogo, logoURL } = await System.fetchLogo();
    const ownLogo = isCustomLogo && logoURL ? logoURL : null;
    setLogo(ownLogo ?? ATLAS_ICON);
    setLoginLogo(ownLogo ?? ATLAS_ICON);
    setIsCustomLogo(!!ownLogo);
  }

  useEffect(() => {
    fetchInstanceLogo();
    window.addEventListener(REFETCH_LOGO_EVENT, fetchInstanceLogo);
    return () => {
      window.removeEventListener(REFETCH_LOGO_EVENT, fetchInstanceLogo);
    };
  }, []);

  return (
    <LogoContext.Provider value={{ logo, setLogo, loginLogo, isCustomLogo }}>
      {children}
    </LogoContext.Provider>
  );
}
