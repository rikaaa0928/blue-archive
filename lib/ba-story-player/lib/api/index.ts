import axios, { AxiosInstance } from "axios";
import { getR2AssetFallbackUrl, getResourcesUrl } from "@/utils";
import { retry } from "radash";

const api: AxiosInstance = axios.create({
  timeout: 10000,
  headers: {
    "Content-Type": "application/json",
  },
});

api.interceptors.response.use(
  response => response,
  error => {
    console.error("API Error:", error);
    return Promise.reject(error);
  }
);

interface ExcelResponse<T> {
  DataList: T[];
}

// 封装重试请求
async function retryableRequest<T>(fn: () => Promise<T>): Promise<T> {
  return retry(
    {
      times: 3,
      delay: 1000,
    },
    async () => fn()
  );
}

async function fetchExcelWithR2Supplement(
  fileName: string,
  keyField: string
): Promise<any[]> {
  const primaryUrl = getResourcesUrl("excel", fileName);
  const r2Url = getR2AssetFallbackUrl(primaryUrl);
  const r2Promise = r2Url
    ? axios
        .get<ExcelResponse<any>>(r2Url, { timeout: 8000 })
        .then(res => (Array.isArray(res.data?.DataList) ? res.data.DataList : null))
        .catch(() => null)
    : Promise.resolve(null);

  let primaryRows: any[] | null = null;
  let primaryError: unknown = null;
  try {
    primaryRows = await retryableRequest(async () => {
      const { data } = await api.get<ExcelResponse<any>>(primaryUrl);
      return data.DataList;
    });
  } catch (err) {
    primaryError = err;
  }

  const r2Rows = await r2Promise;
  if (primaryRows && r2Rows) {
    const mergedByKey = new Map<any, any>();
    for (const row of primaryRows) {
      mergedByKey.set(row[keyField], row);
    }
    for (const row of r2Rows) {
      const existing = mergedByKey.get(row[keyField]);
      mergedByKey.set(row[keyField], existing ? { ...existing, ...row } : row);
    }
    return [...mergedByKey.values()];
  }
  if (primaryRows) {
    return primaryRows;
  }
  if (r2Rows) {
    return r2Rows;
  }
  throw primaryError;
}

// exceltable API
export const excelApi = {
  async getBGNameExcel() {
    return fetchExcelWithR2Supplement("ScenarioBGNameExcelTable.json", "Name");
  },

  async getCharacterNameExcel() {
    return fetchExcelWithR2Supplement(
      "ScenarioCharacterNameExcelTable.json",
      "CharacterName"
    );
  },

  async getBGMExcel() {
    return fetchExcelWithR2Supplement("BGMExcelTable.json", "Id");
  },

  async getTransitionExcel() {
    return fetchExcelWithR2Supplement(
      "ScenarioTransitionExcelTable.json",
      "Name"
    );
  },

  async getBGEffectExcel() {
    return fetchExcelWithR2Supplement(
      "ScenarioBGEffectExcelTable.json",
      "Name"
    );
  },

  async getEmotionExcel() {
    return fetchExcelWithR2Supplement(
      "ScenarioCharacterEmotionExcelTable.json",
      "Name"
    );
  },
};
