// What only an open document needs. The Node build makes a file of this, which
// is read when the first document is opened, so that reading and writing values
// does not pay for the editor.
export { openDocument } from "./core/document.ts";
