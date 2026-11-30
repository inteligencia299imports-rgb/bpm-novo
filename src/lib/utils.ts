import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

const PERSON_NAME_CONNECTORS = new Set(["da", "de", "do", "das", "dos", "e"]);

const capitalizeNameToken = (token: string) =>
  token
    .split("-")
    .map((part) =>
      part
        .split("'")
        .map((segment) => segment ? segment.charAt(0).toUpperCase() + segment.slice(1).toLowerCase() : "")
        .join("'"),
    )
    .join("-");

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Normaliza texto pra busca client-side: minúsculas + remove acentos.
 * Achado real 2026-09-30: buscar "André" não encontrava "Andre Leonardo
 * Peiter" cadastrado sem acento (e vice-versa) — `.includes()` puro é
 * sensível a diacríticos.
 */
export function normalizeSearch(v: string | null | undefined): string {
  return (v ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

export function formatPersonName(name: string | null | undefined): string {
  if (!name) return "";

  return name
    .trim()
    .replace(/\s+/g, " ")
    .split(" ")
    .map((token, index) => {
      const normalizedToken = token.toLowerCase();
      if (index > 0 && PERSON_NAME_CONNECTORS.has(normalizedToken)) return normalizedToken;
      return capitalizeNameToken(normalizedToken);
    })
    .join(" ");
}

/** Pessoa jurídica: tipo_pessoa 'juridica' ou documento com 14 dígitos (CNPJ). */
export function ehPessoaJuridica(tipoPessoa?: string | null, cpfCnpj?: string | null): boolean {
  if (tipoPessoa) return tipoPessoa === 'juridica';
  return (cpfCnpj || '').replace(/\D/g, '').length === 14;
}

/**
 * Nome de cliente/fornecedor para tela e gravação: pessoa jurídica SEMPRE em
 * maiúsculas (pedido do usuário, 2026-11-30, vale para todo o sistema e
 * contratos); pessoa física segue formatPersonName.
 */
export function formatNomeCliente(
  nome: string | null | undefined,
  tipoPessoa?: string | null,
  cpfCnpj?: string | null,
): string {
  if (ehPessoaJuridica(tipoPessoa, cpfCnpj)) return (nome || '').trim().replace(/\s+/g, ' ').toUpperCase();
  return formatPersonName(nome);
}

export function formatPersonNameInput(name: string | null | undefined): string {
  if (!name) return "";

  const hasTrailingSpace = /\s$/.test(name);
  const formatted = formatPersonName(name);

  return formatted ? `${formatted}${hasTrailingSpace ? " " : ""}` : "";
}

/** Remove hyphens from license plate and uppercase */
export function formatPlaca(placa: string | null | undefined): string | null {
  if (!placa) return null;
  return placa.replace(/-/g, '').toUpperCase();
}

/** Abbreviate name: "João Silva" → "João S." */
export function abbreviateName(name: string): string {
  if (!name) return '';
  const parts = formatPersonName(name).split(/\s+/);
  if (parts.length <= 1) return formatPersonName(name);
  return `${parts[0]} ${parts[parts.length - 1][0]}.`;
}

/** Primeiro nome + sobrenome, sem conectivos: "João de Souza Silva" → "João Silva" */
export function firstLastName(name: string | null | undefined): string {
  const parts = formatPersonName(name || '')
    .split(/\s+/)
    .filter((p) => p && !PERSON_NAME_CONNECTORS.has(p.toLowerCase()));
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1]}`;
}

/** Uppercase model name */
export function formatModelo(modelo: string | null | undefined): string {
  if (!modelo) return '';
  return modelo.toUpperCase();
}

/** Format integer with thousands separator */
export function fmtInt(n: number | null | undefined): string {
  return (n ?? 0).toLocaleString('pt-BR');
}

/** Data de nascimento (ISO "YYYY-MM-DD..." no banco) → "DD/MM/AAAA". Vazio → undefined. */
export function formatDataNascimento(v: string | null | undefined): string | undefined {
  if (!v) return undefined;
  const s = String(v);
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
  return s || undefined;
}
