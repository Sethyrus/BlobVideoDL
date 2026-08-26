"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useDownloads } from "@/context/downloads-context";
import styles from "./Sidebar.module.css";

const NAV_ITEMS = [
  { href: "/", label: "Inicio" },
  { href: "/descargas", label: "Descargas" },
  { href: "/ajustes", label: "Ajustes" },
] as const;

export function Sidebar() {
  const pathname = usePathname();
  const { downloads } = useDownloads();
  const activeCount = downloads.filter((d) => d.status === "queued" || d.status === "downloading").length;

  return (
    <nav className={styles.sidebar}>
      <span className={styles.title}>Blob Video DL</span>
      <ul className={styles.nav}>
        {NAV_ITEMS.map((item) => (
          <li key={item.href}>
            <Link href={item.href} className={pathname === item.href ? styles.active : undefined}>
              <span>{item.label}</span>
              {item.href === "/descargas" && activeCount > 0 && <span className={styles.badge}>{activeCount}</span>}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
