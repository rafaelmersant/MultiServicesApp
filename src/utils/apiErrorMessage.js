// Django errors may contain strings, lists or nested field dictionaries.
export function apiErrorMessage(data) {
  if (data == null || data === "null") return "";
  if (typeof data === "string") return data;
  if (Array.isArray(data)) return data.map(apiErrorMessage).filter(Boolean).join("\n");
  if (typeof data === "object") return Object.entries(data).map(([field, value]) => {
    const message = apiErrorMessage(value);
    return message ? `${field}: ${message}` : "";
  }).filter(Boolean).join("\n");
  return String(data);
}
