export const PRODUCT_WEBSITE_URL = "https://thandoff.com/";
export const PRODUCT_DOCS_ORIGIN = "https://docs.thandoff.com";
export const PRODUCT_REPOSITORY_URL = "https://github.com/edgestorage/task-handoff";

export function productDocsUrl(locale: string) {
  return `${PRODUCT_DOCS_ORIGIN}/${locale === "zh-CN" ? "zh" : "en"}/`;
}

export function productDocsGuideUrl(locale: string) {
  return `${productDocsUrl(locale)}guide/`;
}
