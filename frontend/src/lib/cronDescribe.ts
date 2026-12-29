/** Lightweight 5-field UTC cron validator & human-readable formatter for Koda schedules. */

const CRON_PART_RE = /^[0-9*,/-]+$/;

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function validateField(part: string, min: number, max: number): boolean {
  if (!CRON_PART_RE.test(part)) return false;
  for (const segment of part.split(",")) {
    if (!segment) return false;
    const [base, stepStr, extra] = segment.split("/");
    if (extra !== undefined) return false;
    if (stepStr !== undefined) {
      const step = Number(stepStr);
      if (!Number.isInteger(step) || step <= 0) return false;
    }
    if (base === "*") continue;
    if (base.includes("-")) {
      const [sStr, eStr, extraRange] = base.split("-");
      if (extraRange !== undefined) return false;
      const start = Number(sStr);
      const end = Number(eStr);
      if (!Number.isInteger(start) || !Number.isInteger(end)) return false;
      if (start < min || end > max || start > end) return false;
    } else {
      const val = Number(base);
      if (!Number.isInteger(val) || val < min || val > max) return false;
    }
  }
  return true;
}

function pad2(val: string): string {
  return val.padStart(2, "0");
}

export function describeCron(expr: string): { valid: boolean; summary: string } {
  const trimmed = (expr || "").trim();
  const parts = trimmed.split(/\s+/);
  if (parts.length !== 5) {
    return {
      valid: false,
      summary: "Must have 5 fields: minute hour day-of-month month day-of-week",
    };
  }
  const [min, hour, dom, month, dow] = parts;
  if (
    !validateField(min, 0, 59) ||
    !validateField(hour, 0, 23) ||
    !validateField(dom, 1, 31) ||
    !validateField(month, 1, 12) ||
    !validateField(dow, 0, 7)
  ) {
    return {
      valid: false,
      summary: "Invalid cron field range or syntax",
    };
  }

  if (min === "*" && hour === "*" && dom === "*" && month === "*" && dow === "*") {
    return { valid: true, summary: "Every minute (UTC)" };
  }
  if (min.startsWith("*/") && hour === "*" && dom === "*" && month === "*" && dow === "*") {
    const n = Number(min.slice(2));
    return { valid: true, summary: `Every ${n} minute${n === 1 ? "" : "s"} (UTC)` };
  }
  if (/^\d+$/.test(min) && hour === "*" && dom === "*" && month === "*" && dow === "*") {
    return { valid: true, summary: `Every hour at :${pad2(min)} UTC` };
  }
  if (/^\d+$/.test(min) && hour.startsWith("*/") && dom === "*" && month === "*" && dow === "*") {
    const n = Number(hour.slice(2));
    return {
      valid: true,
      summary: `Every ${n} hour${n === 1 ? "" : "s"} at :${pad2(min)} UTC`,
    };
  }
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && dom === "*" && month === "*") {
    const timeStr = `${pad2(hour)}:${pad2(min)} UTC`;
    if (dow === "*") return { valid: true, summary: `Daily at ${timeStr}` };
    if (dow === "1-5") return { valid: true, summary: `Weekdays (Mon–Fri) at ${timeStr}` };
    if (dow === "0,6" || dow === "6,0") {
      return { valid: true, summary: `Weekends at ${timeStr}` };
    }
    if (/^[0-7]$/.test(dow)) {
      const idx = Number(dow) === 7 ? 0 : Number(dow);
      return { valid: true, summary: `Every ${DAY_NAMES[idx]} at ${timeStr}` };
    }
  }
  return { valid: true, summary: `Custom schedule (${trimmed} · UTC)` };
}
