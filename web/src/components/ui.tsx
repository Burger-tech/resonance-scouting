import type { CSSProperties, ReactNode } from "react";
import { Icon } from "./icons";

/** Web counterparts of android/.../ui/ScoutingComponents.kt. */

export function PageHeading({
  title,
  subtitle,
  trailing,
}: {
  title: string;
  subtitle?: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <div className="page-heading">
      <div className="page-heading-main">
        <h1 className="page-title t-display">{title}</h1>
        <div className="accent-rule" />
        {subtitle != null && <div className="page-subtitle t-body-sm">{subtitle}</div>}
      </div>
      {trailing != null && <div className="page-heading-trailing">{trailing}</div>}
    </div>
  );
}

export function SectionHeading({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="section-heading">
      <div className="section-heading-main">
        <h2 className="t-title">{title}</h2>
        {subtitle != null && <div className="section-subtitle t-body-sm">{subtitle}</div>}
      </div>
      {action != null && <div style={{ display: "flex", alignItems: "center" }}>{action}</div>}
    </div>
  );
}

export function Card({
  children,
  flush,
  className = "",
  style,
}: {
  children: ReactNode;
  flush?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <section className={`card ${flush ? "flush" : ""} ${className}`} style={style}>
      {children}
    </section>
  );
}

export const Divider = () => <div className="divider" />;

export function StatusPill({ text, color = "var(--silver)" }: { text: string; color?: string }) {
  return (
    <span className="pill" style={{ "--pill": color } as CSSProperties}>
      {text}
    </span>
  );
}

type ButtonProps = {
  children: ReactNode;
  onClick?: () => void;
  href?: string;
  disabled?: boolean;
  block?: boolean;
  type?: "button" | "submit";
};

function ButtonBase({ variant, children, onClick, href, disabled, block, type = "button" }: ButtonProps & { variant: string }) {
  const cls = `btn ${variant} ${block ? "btn-block" : ""}`;
  if (href && !disabled) {
    return (
      <a className={cls} href={href}>
        {children}
      </a>
    );
  }
  return (
    <button className={cls} onClick={onClick} disabled={disabled} type={type}>
      {children}
    </button>
  );
}

export const PrimaryButton = (p: ButtonProps) => <ButtonBase variant="btn-primary" {...p} />;
export const SecondaryButton = (p: ButtonProps) => <ButtonBase variant="btn-secondary" {...p} />;

export function TextAction({ children, href, onClick }: { children: ReactNode; href?: string; onClick?: () => void }) {
  return href ? (
    <a className="text-action" href={href}>
      {children}
    </a>
  ) : (
    <button className="text-action" onClick={onClick} type="button">
      {children}
    </button>
  );
}

export function SearchField({
  value,
  onChange,
  placeholder = "Search teams, matches, notes",
  trailing,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  trailing?: string;
}) {
  return (
    <label className="search">
      <Icon name="search" size={17} />
      <input
        type="search"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        aria-label={placeholder}
      />
      {trailing && <span className="t-label-sm">{trailing}</span>}
    </label>
  );
}

export interface StatItem {
  label: string;
  value: string;
  accent?: string;
}

export function StatStrip({ items }: { items: StatItem[] }) {
  return (
    <div className="stat-strip" style={{ "--cols": items.length } as CSSProperties}>
      {items.map((it) => (
        <div className="stat" key={it.label}>
          <div className="stat-label">{it.label}</div>
          <div className="stat-value ellipsis tabular" style={{ color: it.accent ?? "var(--text)" }}>
            {it.value}
          </div>
        </div>
      ))}
    </div>
  );
}

export function EmptyStateCard({ title, body, children }: { title: string; body: ReactNode; children?: ReactNode }) {
  return (
    <Card style={{ padding: 20 }}>
      <div className="t-title-lg">{title}</div>
      <div className="t-body c-muted" style={{ marginTop: 4 }}>
        {body}
      </div>
      {children && <div style={{ marginTop: 14 }}>{children}</div>}
    </Card>
  );
}

export function Field({
  label,
  value,
  onChange,
  placeholder,
  type = "text",
  hint,
  autoComplete,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  hint?: string;
  autoComplete?: string;
}) {
  return (
    <div className="field">
      <label>
        {label}
        <input
          style={{ marginTop: 5 }}
          type={type}
          value={value}
          placeholder={placeholder}
          autoComplete={autoComplete}
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
        />
      </label>
      {hint && <div className="field-hint">{hint}</div>}
    </div>
  );
}
