import { request } from "../../api/client.js";
import { createOfficeDirectoryApi } from "./api.js";
export const officeApi = createOfficeDirectoryApi(request);
