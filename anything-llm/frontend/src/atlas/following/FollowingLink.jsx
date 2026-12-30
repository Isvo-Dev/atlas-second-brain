import { useEffect, useState } from "react";
import { NavLink } from "react-router-dom";
import { Rss } from "@phosphor-icons/react";
import FollowApi, { FOLLOWING_CHANGED } from "./followApi";
import "./following.css";

const EVERY_MS = 60_000;

/** The way to the Following page in the sidebar, with the number of new pieces. */
export default function FollowingLink() {
  const [count, setCount] = useState(0);

  useEffect(() => {
    let left = false;
    const refresh = () =>
      FollowApi.countNew()
        .then((answer) => !left && setCount(answer.count))
        // The next minute asks again.
        .catch(() => {});
    refresh();
    const timer = setInterval(refresh, EVERY_MS);
    window.addEventListener(FOLLOWING_CHANGED, refresh);
    return () => {
      left = true;
      clearInterval(timer);
      window.removeEventListener(FOLLOWING_CHANGED, refresh);
    };
  }, []);

  return (
    <NavLink
      to="/following"
      className={({ isActive }) =>
        `atlas-nav-item ${isActive ? "is-active" : ""}`
      }
      data-testid="atlas-following-link"
    >
      <Rss size={16} weight="bold" />
      <span>Following</span>
      {count > 0 && (
        <span className="atlas-badge is-emerald atlas-follow-count">
          {count} new
        </span>
      )}
    </NavLink>
  );
}
