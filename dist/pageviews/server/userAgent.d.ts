/** The device class a user agent names: `tablet`, `mobile` or `desktop`. */
export declare const deviceClass: (userAgent: string) => "desktop" | "mobile" | "tablet";
/** The browser family a user agent names, or `Other` when none matches. */
export declare const browserFamily: (userAgent: string) => "Chrome" | "Chromium" | "Edge" | "Firefox" | "Internet Explorer" | "Opera" | "Other" | "Safari" | "Samsung Internet";
