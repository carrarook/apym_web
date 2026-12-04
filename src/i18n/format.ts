import type { Locale } from "@/lib/i18n";

export const DEFAULT_TIME_ZONE = "Asia/Kolkata";

export function formatDate(value: Date | string | number, locale: Locale) {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: DEFAULT_TIME_ZONE }).format(new Date(value));
}

export function formatMonthYear(value: Date, locale: Locale) {
  return new Intl.DateTimeFormat(locale, {
    month: "long",
    year: "numeric",
    timeZone: DEFAULT_TIME_ZONE,
  }).format(value);
}

export function formatMonthName(month: number, locale: Locale) {
  const monthDate = new Date(Date.UTC(2000, month - 1, 1));
  return new Intl.DateTimeFormat(locale, {
    month: "long",
    timeZone: DEFAULT_TIME_ZONE,
  }).format(monthDate);
}

export function formatNumber(value: number, locale: Locale) {
  return new Intl.NumberFormat(locale).format(value);
}

export function formatCurrency(value: number, locale: Locale, currency = "INR") {
  return new Intl.NumberFormat(locale, { style: "currency", currency }).format(value);
}
