export const SHARE_CACHE = "rex-web-share";
export const SHARE_LANDING = "./?share=1";
export const FILE_NAME_HEADER = "x-file-name";

const SHARED_TEXT_FILE = "shared/text";
export const SHARED_TEXT = `./${SHARED_TEXT_FILE}`;
export const sharedFilePath = (index: number) => `./shared/${index}`;
export const isSharedText = (url: string) =>
  new URL(url).pathname.endsWith(`/${SHARED_TEXT_FILE}`);
