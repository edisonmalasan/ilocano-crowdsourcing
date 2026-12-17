"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { SignOutButton } from "@/app/researcher/sign-out-button";
import { RESEARCHER_HOME } from "@/lib/admin/routes";

import styles from "./researcher-sidebar.module.css";

const sections = [
  { label: "Overview", href: RESEARCHER_HOME, icon: "overview" },
  { label: "Entries", href: `${RESEARCHER_HOME}#entries`, icon: "entries" },
  { label: "Withdrawals", href: "/researcher/withdrawals", icon: "withdrawals" },
  { label: "Exports", href: `${RESEARCHER_HOME}#exports`, icon: "exports" },
] as const;

const iconPaths = {
  overview: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  entries: "M5 3h14v18H5z M8 8h8 M8 12h8 M8 16h5",
  withdrawals: "M3 12h18 M7 12l4-4 M7 12l4 4 M17 4h4v16h-4",
  exports: "M12 3v12 M7 10l5 5 5-5 M4 16v5h16v-5",
  signOut: "M9 4H4v16h5 M9 12h12 M17 8l4 4-4 4",
  menu: "M4 6h16 M4 12h16 M4 18h16",
  close: "m6 6 12 12 M18 6 6 18",
};

function Icon({ name }: { name: keyof typeof iconPaths }) {
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={styles.icon}
    >
      <path d={iconPaths[name]} />
    </svg>
  );
}

function Brand() {
  return (
    <div className={styles.brand}>
      <span className={styles.brandMark} aria-hidden="true">
        S<span>.</span>
      </span>
      <span className={styles.brandText}>
        <strong>Sadino</strong>
        <span>Researcher area</span>
      </span>
    </div>
  );
}

function subscribeToHash(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

function SidebarLinks({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const hash = useSyncExternalStore(
    subscribeToHash,
    () => window.location.hash,
    () => "",
  );
  const destination = pathname === RESEARCHER_HOME ? `${pathname}${hash}` : pathname;

  return (
    <nav aria-label="Researcher" className={styles.navigation}>
      {sections.map(({ label, href, icon }) => {
        const current =
          destination === href || (icon === "overview" && destination === "/researcher#main");
        const ancestor = icon === "entries" && pathname.startsWith("/researcher/entries/");

        return (
          <a
            key={href}
            href={href}
            onClick={onNavigate}
            aria-current={current ? (href.includes("#") ? "location" : "page") : undefined}
            data-active={current || ancestor ? "" : undefined}
            className={styles.navLink}
          >
            <Icon name={icon} />
            <span className={styles.label}>{label}</span>
          </a>
        );
      })}
    </nav>
  );
}

function SidebarAccount() {
  return (
    <div className={styles.account}>
      <SignOutButton className={styles.signOut} icon={<Icon name="signOut" />} />
    </div>
  );
}

// Adapts the Aceternity demo's expanding desktop rail and mobile drawer.
export function ResearcherSidebar() {
  const drawer = useRef<HTMLDialogElement>(null);
  const [isOpen, setIsOpen] = useState(false);

  function closeDrawer() {
    drawer.current?.close();
  }

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 48rem)");
    function closeOnDesktop(event: MediaQueryListEvent) {
      if (event.matches) closeDrawer();
    }
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, []);

  return (
    <>
      <aside className={styles.rail}>
        <Brand />
        <SidebarLinks />
        <SidebarAccount />
      </aside>

      <div className={styles.mobileBar}>
        <Brand />
        <button
          type="button"
          className={styles.iconButton}
          aria-label="Open researcher navigation"
          aria-haspopup="dialog"
          aria-controls="researcher-navigation"
          aria-expanded={isOpen}
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            drawer.current?.showModal();
            setIsOpen(true);
          }}
        >
          <Icon name="menu" />
        </button>
      </div>

      <dialog
        ref={drawer}
        id="researcher-navigation"
        aria-label="Researcher navigation"
        className={styles.drawer}
        onClose={() => setIsOpen(false)}
      >
        <div className={styles.drawerBody}>
          <div className={styles.drawerHeader}>
            <Brand />
            <button
              type="button"
              className={styles.iconButton}
              aria-label="Close researcher navigation"
              onClick={closeDrawer}
            >
              <Icon name="close" />
            </button>
          </div>
          <SidebarLinks onNavigate={closeDrawer} />
          <SidebarAccount />
        </div>
      </dialog>
    </>
  );
}
