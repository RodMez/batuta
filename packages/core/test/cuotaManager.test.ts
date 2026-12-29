import { describe, expect, it } from "vitest";
import {
  BACKOFF_BASE_USAGE_MS,
  CuotaManager,
  ErrorCuotaNoDisponible,
  evaluarCuota,
  MAX_INTENTOS_USAGE,
  obtenerBucketsParaModelo,
  parsearRespuestaUso,
} from "../src/cuotaManager.js";
import { EjecutorComandos } from "../src/commandRunner.js";
import type { Reloj } from "../src/sistema.js";

const FIXTURE_USAGE_REAL = JSON.stringify({
  conversation_id: "",
  status: "SUCCESS",
  response: "...",
  command: {
    name: "usage",
    data: {
      description: "Limits test",
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.8355071544647217,
              reset_time: "2026-10-15T05:21:27Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0.9687673449516296,
              reset_time: "2026-10-14T05:24:32Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.001422800007276237,
              reset_time: "2026-10-15T05:20:12Z",
            },
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0.9770287871360779,
              reset_time: "2026-10-14T05:34:28Z",
            },
            {
              id: "nuevo-bucket-futuro",
              remaining_fraction: 0.5,
              extra_data: "desconocido",
            },
          ],
        },
      ],
    },
  },
});

describe("Módulo de Cuotas (cuotaManager)", () => {
  it("mapea nombres de modelos a sus buckets correspondientes", () => {
    expect(obtenerBucketsParaModelo("gemini-3.8-flash-low")).toEqual([
      "gemini-5h",
      "gemini-weekly",
    ]);
    expect(obtenerBucketsParaModelo("claude-sonnet-4-6")).toEqual([
      "3p-5h",
      "3p-weekly",
    ]);
    expect(obtenerBucketsParaModelo("claude-opus-4-6-thinking")).toEqual([
      "3p-5h",
      "3p-weekly",
    ]);
    expect(obtenerBucketsParaModelo("gpt-oss-120b-medium")).toEqual([
      "3p-5h",
      "3p-weekly",
    ]);
  });

  it("parsea la respuesta real de /usage tolerando campos nuevos y buckets desconocidos", () => {
    const buckets = parsearRespuestaUso(FIXTURE_USAGE_REAL);
    expect(buckets.length).toBe(5);
    const semanal3p = buckets.find((b) => b.id === "3p-weekly");
    expect(semanal3p).toBeDefined();
    expect(semanal3p?.remaining_fraction).toBeCloseTo(0.00142, 4);
    expect(semanal3p?.reset_time).toBe("2026-10-15T05:20:12Z");
  });

  it("evalúa cuota proactiva: detecta 0.0014 bajo el umbral 0.05 y escoge el reset_time más tardío", () => {
    const buckets = parsearRespuestaUso(FIXTURE_USAGE_REAL);

    // Con umbral de 0.05, 3p-weekly (0.0014) está por debajo
    const evaluacion3p = evaluarCuota(buckets, "claude-sonnet-4-6", 0.05);
    expect(evaluacion3p.suficiente).toBe(false);
    expect(evaluacion3p.bucketsBajoUmbral.length).toBe(1);
    expect(evaluacion3p.bucketsBajoUmbral[0].id).toBe("3p-weekly");
    expect(evaluacion3p.resetTimeMasTardio).toBe("2026-10-15T05:20:12Z");

    // Con umbral de 0.001, 0.0014 está por encima
    const evaluacionPermisiva = evaluarCuota(buckets, "claude-sonnet-4-6", 0.001);
    expect(evaluacionPermisiva.suficiente).toBe(true);
    expect(evaluacionPermisiva.bucketsBajoUmbral.length).toBe(0);

    // Gemini tiene ~83% y ~96%, supera con creces el 0.05
    const evaluacionGemini = evaluarCuota(buckets, "gemini-3.8-flash-low", 0.05);
    expect(evaluacionGemini.suficiente).toBe(true);
    expect(evaluacionGemini.bucketsBajoUmbral.length).toBe(0);
  });

  it("selecciona el reset_time más tardío cuando dos buckets están bajo el umbral", () => {
    const bucketsSimulados = [
      {
        id: "3p-5h",
        remaining_fraction: 0.02,
        reset_time: "2026-10-14T05:00:00Z",
      },
      {
        id: "3p-weekly",
        remaining_fraction: 0.01,
        reset_time: "2026-10-15T12:00:00Z", // Este es el más tardío
      },
    ];

    const res = evaluarCuota(bucketsSimulados, "claude-sonnet-4-6", 0.05);
    expect(res.suficiente).toBe(false);
    expect(res.bucketsBajoUmbral.length).toBe(2);
    expect(res.resetTimeMasTardio).toBe("2026-10-15T12:00:00Z");
  });

  it("compara reset_time cronológicamente según Date.parse y no como texto alfabético", () => {
    // 10:30:00+02:00 es en realidad 08:30:00Z (más temprano que 09:00:00Z)
    // Una comparación alfabética errónea devolvería 10:30:00+02:00
    const bucketsConZonas = [
      {
        id: "3p-5h",
        remaining_fraction: 0.01,
        reset_time: "2026-10-14T09:00:00Z",
      },
      {
        id: "3p-weekly",
        remaining_fraction: 0.01,
        reset_time: "2026-10-14T10:30:00+02:00",
      },
    ];

    const res = evaluarCuota(bucketsConZonas, "claude-sonnet-4-6", 0.05);
    expect(res.suficiente).toBe(false);
    expect(res.resetTimeMasTardio).toBe("2026-10-14T09:00:00Z");
  });

  it("falla si /usage no contiene ninguno de los buckets esperados para el modelo", () => {
    const bucketsAjenos = [
      {
        id: "bucket-desconocido",
        remaining_fraction: 1.0,
        reset_time: "2026-10-14T05:00:00Z",
      },
    ];

    expect(() =>
      evaluarCuota(bucketsAjenos, "gemini-3.8-flash-low", 0.05),
    ).toThrow(/Catálogo de cuota incompleto/);
  });

  it("falla si falta uno de los dos buckets del par (1/2) para no perder control", () => {
    const soloUno = [
      {
        id: "3p-5h",
        remaining_fraction: 0.9,
        reset_time: "2026-10-14T05:00:00Z",
      },
    ];
    expect(() => evaluarCuota(soloUno, "claude-sonnet-4-6", 0.05)).toThrow(
      /faltan los buckets.*3p-weekly/,
    );
  });

  it("reset_time ausente deja resetTimeMasTardio en null para reanudar sin hora exacta", () => {
    const sinReset = [
      { id: "3p-5h", remaining_fraction: 0.01 },
      { id: "3p-weekly", remaining_fraction: 0.01 },
    ];
    const res = evaluarCuota(sinReset, "claude-sonnet-4-6", 0.05);
    expect(res.suficiente).toBe(false);
    expect(res.resetTimeMasTardio).toBeNull();
  });

  it("remaining_fraction 0 con umbral 0 es insuficiente (borde A-03)", () => {
    const bucketsCero = [
      { id: "3p-5h", remaining_fraction: 0, reset_time: "2026-10-14T05:00:00Z" },
      { id: "3p-weekly", remaining_fraction: 0.5, reset_time: "2026-10-15T05:00:00Z" },
    ];
    const res = evaluarCuota(bucketsCero, "claude-sonnet-4-6", 0);
    expect(res.suficiente).toBe(false);
    expect(res.bucketsBajoUmbral.map((b) => b.id)).toContain("3p-5h");
  });

  it("consultarBuckets pasa entornoExtra de sesión OAuth (A-03)", async () => {
    let entornoCapturado: Record<string, string> | undefined;
    const simulador: EjecutorComandos = {
      ejecutarArgs: async (_bin, _args, opciones) => {
        entornoCapturado = opciones?.entornoExtra;
        return {
          codigoSalida: 0,
          salidaEstandar: FIXTURE_USAGE_REAL,
          salidaError: "",
          duracionMs: 10,
          timeoutVencido: false,
        };
      },
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
    };
    const manager = new CuotaManager({ ejecutor: simulador });
    await manager.consultarBuckets(true);
    expect(entornoCapturado).toBeDefined();
  });

  it("CuotaManager reintenta con backoff exponencial y lanza ErrorCuotaNoDisponible al agotar intentos", async () => {
    let llamadas = 0;
    const esperas: number[] = [];
    const simulador: EjecutorComandos = {
      ejecutarArgs: async () => {
        llamadas++;
        return {
          codigoSalida: 1,
          salidaEstandar: "",
          salidaError: "Error de red al consultar cuota",
          duracionMs: 100,
          timeoutVencido: false,
        };
      },
      ejecutar: async () => ({
        codigoSalida: 1,
        salidaEstandar: "",
        salidaError: "Error de red al consultar cuota",
        duracionMs: 100,
        timeoutVencido: false,
      }),
    };

    const manager = new CuotaManager({
      ejecutor: simulador,
      esperar: async (ms) => {
        esperas.push(ms);
      },
    });
    await expect(manager.consultarBuckets()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ErrorCuotaNoDisponible &&
        err.message.includes(
          "Error al consultar /usage de agy (código 1): Error de red al consultar cuota",
        ),
    );
    expect(llamadas).toBe(MAX_INTENTOS_USAGE);
    expect(esperas).toEqual([BACKOFF_BASE_USAGE_MS, BACKOFF_BASE_USAGE_MS * 2]);
  });

  it("CuotaManager se recupera si un reintento de /usage tiene éxito tras fallos transitorios", async () => {
    let llamadas = 0;
    const esperas: number[] = [];
    const simulador: EjecutorComandos = {
      ejecutarArgs: async () => {
        llamadas++;
        if (llamadas === 1) {
          return {
            codigoSalida: null,
            salidaEstandar: "",
            salidaError: "",
            duracionMs: 30_000,
            timeoutVencido: true,
          };
        }
        if (llamadas === 2) {
          return {
            codigoSalida: 0,
            salidaEstandar: "{truncado",
            salidaError: "",
            duracionMs: 50,
            timeoutVencido: false,
          };
        }
        return {
          codigoSalida: 0,
          salidaEstandar: FIXTURE_USAGE_REAL,
          salidaError: "",
          duracionMs: 50,
          timeoutVencido: false,
        };
      },
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
    };

    const manager = new CuotaManager({
      ejecutor: simulador,
      esperar: async (ms) => {
        esperas.push(ms);
      },
    });
    const buckets = await manager.consultarBuckets(true);
    expect(buckets.length).toBe(5);
    expect(llamadas).toBe(3);
    expect(esperas).toEqual([BACKOFF_BASE_USAGE_MS, BACKOFF_BASE_USAGE_MS * 2]);
  });

  it("CuotaManager lanza ErrorCuotaNoDisponible si el ejecutor arroja excepción en todos los intentos", async () => {
    let llamadas = 0;
    const simulador: EjecutorComandos = {
      ejecutarArgs: async () => {
        llamadas++;
        throw new Error("ENOENT agy");
      },
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
    };
    const manager = new CuotaManager({
      ejecutor: simulador,
      esperar: async () => {},
    });
    await expect(manager.consultarBuckets()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ErrorCuotaNoDisponible &&
        err.message.includes("ENOENT agy"),
    );
    expect(llamadas).toBe(MAX_INTENTOS_USAGE);
  });

  it("CuotaManager respeta el reloj inyectado para el TTL de caché", async () => {
    let llamadas = 0;
    let instanteIso = "2026-12-29T00:00:00.000Z";
    const reloj: Reloj = { ahoraIso: () => instanteIso };
    const simulador: EjecutorComandos = {
      ejecutarArgs: async () => {
        llamadas++;
        return {
          codigoSalida: 0,
          salidaEstandar: FIXTURE_USAGE_REAL,
          salidaError: "",
          duracionMs: 10,
          timeoutVencido: false,
        };
      },
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
    };

    const manager = new CuotaManager({
      ejecutor: simulador,
      cacheTtlMs: 5000,
      reloj,
    });
    await manager.verificarCuotaModelo("gemini-3.8-flash-low");
    expect(llamadas).toBe(1);

    instanteIso = "2026-12-29T00:00:04.000Z";
    await manager.verificarCuotaModelo("gemini-3.8-flash-low");
    expect(llamadas).toBe(1);

    instanteIso = "2026-12-29T00:00:06.000Z";
    await manager.verificarCuotaModelo("gemini-3.8-flash-low");
    expect(llamadas).toBe(2);
  });

  it("verificarCuotaModelo no envuelve catálogo incompleto en ErrorCuotaNoDisponible", async () => {
    const simulador: EjecutorComandos = {
      ejecutarArgs: async () => ({
        codigoSalida: 0,
        salidaEstandar: JSON.stringify({
          command: { data: { groups: [{ buckets: [{ id: "gemini-5h", remaining_fraction: 0.9 }] }] } },
        }),
        salidaError: "",
        duracionMs: 10,
        timeoutVencido: false,
      }),
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
    };
    const manager = new CuotaManager({ ejecutor: simulador, esperar: async () => {} });
    await expect(manager.verificarCuotaModelo("gemini-3.8-flash-low")).rejects.toSatisfy(
      (err: unknown) =>
        !(err instanceof ErrorCuotaNoDisponible) &&
        err instanceof Error &&
        /Catálogo de cuota incompleto/.test(err.message),
    );
  });

  it("CuotaManager cachea resultados y los invalida cuando se pide forzar fresca", async () => {
    let llamadas = 0;
    const simulador: EjecutorComandos = {
      ejecutarArgs: async () => {
        llamadas++;
        return {
          codigoSalida: 0,
          salidaEstandar: FIXTURE_USAGE_REAL,
          salidaError: "",
          duracionMs: 10,
          timeoutVencido: false,
        };
      },
      ejecutar: async () => {
        throw new Error("No debe llamar");
      },
    };

    const manager = new CuotaManager({
      ejecutor: simulador,
      cacheTtlMs: 5000,
    });

    await manager.verificarCuotaModelo("gemini-3.8-flash-low");
    expect(llamadas).toBe(1);

    // Segunda llamada dentro del TTL no repite invocación
    await manager.verificarCuotaModelo("gemini-3.8-flash-low");
    expect(llamadas).toBe(1);

    // Forzar fresca sí invoca
    await manager.verificarCuotaModelo("gemini-3.8-flash-low", 0.05, true);
    expect(llamadas).toBe(2);
  });
});
