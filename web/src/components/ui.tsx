import { useState, type CSSProperties, type ReactNode } from "react";
import { Icon } from "./icons";

/** Shared building blocks, styled after the tablet app's ScoutingComponents.kt. */

export function PageHeading({
  title,
  subtitle,
  trailing,
  crumbs,
}: {
  title: string;
  subtitle?: ReactNode;
  trailing?: ReactNode;
  crumbs?: ReactNode;
}) {
  return (
    <div>
      {crumbs && <div className="crumbs t-label">{crumbs}</div>}
      <div className="page-heading">
        <div className="page-heading-main">
          <h1 className="page-title t-display">{title}</h1>
          <div className="accent-rule" />
          {subtitle != null && <div className="page-subtitle t-body-sm">{subtitle}</div>}
        </div>
        {trailing != null && <div className="page-heading-trailing">{trailing}</div>}
      </div>
    </div>
  );
}

export function SectionHeading({ title, subtitle, action }: { title: string; subtitle?: ReactNode; action?: ReactNode }) {
  return (
    <div className="section-heading">
      <div className="section-heading-main">
        <h2 className="t-title">{title}</h2>
        {subtitle != null && <div className="section-subtitle t-body-sm">{subtitle}</div>}
      </div>
      {action != null && <div style={{ display: "flex", alignItems: "center", gap: 8 }}>{action}</div>}
    </div>
  );
}

export function Card({
  children,
  flush,
  className = "",
  style,
  title,
  subtitle,
  action,
}: {
  children: ReactNode;
  flush?: boolean;
  className?: string;
  style?: CSSProperties;
  /** When set, renders a header row and makes the card flush. */
  title?: string;
  subtitle?: ReactNode;
  action?: ReactNode;
}) {
  if (title) {
    return (
      <section className={`card flush ${className}`} style={style}>
        <div className="card-head">
          <SectionHeading title={title} subtitle={subtitle} action={action} />
        </div>
        {children}
      </section>
    );
  }
  return (
    <section className={`card ${flush ? "flush" : ""} ${className}`} style={style}>
      {children}
    </section>
  );
}

export const Divider = () => <div className="divider" />;

export function StatusPill({ text, color = "var(--silver)", icon }: { text: string; color?: string; icon?: ReactNode }) {
  return (
    <span className="pill" style={{ "--pill": color } as CSSProperties}>
      {icon}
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
  small?: boolean;
  type?: "button" | "submit";
  title?: string;
};

function ButtonBase({ variant, children, onClick, href, disabled, block, small, type = "button", title }: ButtonProps & { variant: string }) {
  const cls = `btn ${variant} ${block ? "btn-block" : ""} ${small ? "btn-sm" : ""}`;
  if (href && !disabled) {
    return (
      <a className={cls} href={href} title={title}>
        {children}
      </a>
    );
  }
  return (
    <button className={cls} onClick={onClick} disabled={disabled} type={type} title={title}>
      {children}
    </button>
  );
}

export const PrimaryButton = (p: ButtonProps) => <ButtonBase variant="btn-primary" {...p} />;
export const SecondaryButton = (p: ButtonProps) => <ButtonBase variant="btn-secondary" {...p} />;
export const DangerButton = (p: ButtonProps) => <ButtonBase variant="btn-danger" {...p} />;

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

/** Inline filter input for a table or list. */
export function Filter({
  value,
  onChange,
  placeholder,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  label?: string;
}) {
  return (
    <label className="filter">
      <Icon name="search" size={16} />
      <input
        type="search"
        value={value}
        placeholder={placeholder}
        aria-label={label ?? placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onChange("");
        }}
      />
    </label>
  );
}

export function Chip({ pressed, onClick, children }: { pressed: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="chip" aria-pressed={pressed} onClick={onClick}>
      {children}
    </button>
  );
}

export interface TileItem {
  label: string;
  value: string;
  note?: ReactNode;
  accent?: boolean;
}

/** Row of stat tiles: label, value, optional note. */
export function Tiles({ items }: { items: TileItem[] }) {
  return (
    <div className="tiles">
      {items.map((it) => (
        <div className={`tile ${it.accent ? "accent" : ""}`} key={it.label}>
          <div className="tile-label">{it.label}</div>
          <div className="tile-value ellipsis">{it.value}</div>
          {it.note != null && <div className="tile-note ellipsis">{it.note}</div>}
        </div>
      ))}
    </div>
  );
}

/** Composite score as a number plus a thin meter against the maximum. */
export function Meter({ value, max, label }: { value: number; max: number; label: string }) {
  return (
    <div className="meter" title={label}>
      <div className="meter-track" aria-hidden="true">
        <div className="meter-fill" style={{ width: `${Math.max(0, Math.min(1, value / max)) * 100}%` }} />
      </div>
      <span className="meter-value">{label}</span>
    </div>
  );
}

export function EmptyStateCard({ title, body, children }: { title: string; body: ReactNode; children?: ReactNode }) {
  return (
    <Card style={{ padding: 24 }}>
      <div className="t-title-lg">{title}</div>
      <div className="t-body c-muted" style={{ marginTop: 4 }}>
        {body}
      </div>
      {children && <div style={{ marginTop: 14, display: "flex", gap: 8, flexWrap: "wrap" }}>{children}</div>}
    </Card>
  );
}

export function Skeleton({ height = 16, width = "100%" }: { height?: number; width?: number | string }) {
  return <div className="skeleton" style={{ height, width }} aria-hidden="true" />;
}

export function SelectField({
  label,
  value,
  onChange,
  options,
  hint,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string; disabled?: boolean }[];
  hint?: string;
}) {
  return (
    <div className="field">
      <label>
        {label}
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          {options.map((o) => (
            <option key={o.value} value={o.value} disabled={o.disabled}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      {hint && <div className="field-hint">{hint}</div>}
    </div>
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

/** Text to hand on (a link, a command) with a Copy button. */
export function CopyBox({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="code-box copy-box">
      <pre aria-label={label}>{text}</pre>
      <SecondaryButton small onClick={() => void navigator.clipboard?.writeText(text).then(() => setCopied(true))}>
        {copied ? "Copied" : "Copy"}
      </SecondaryButton>
    </div>
  );
}
