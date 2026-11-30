import React from "react";
import { cn } from "@/lib/utils";

/**
 * Telefone do cliente com o ícone do WhatsApp — clicar abre a conversa no
 * WhatsApp (wa.me), padrão dos sistemas (pedido do usuário, 2026-11-23). Usado no NPS
 * e nos cards "Dados do Cliente".
 */

const onlyDigits = (v: string | number | null | undefined) => String(v ?? "").replace(/\D/g, "");

/** (61) 99999-9999 / (61) 9999-9999; fora disso, devolve como veio. */
export function formatarTelefone(v: string | number | null | undefined): string {
  const d = onlyDigits(v);
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return String(v ?? "");
}

/**
 * Link do WhatsApp; DDI 55 quando o número veio só com DDD. null se não for um
 * telefone válido. Com `mensagem`, a conversa já abre com o texto escrito.
 */
export function linkWhatsApp(v: string | number | null | undefined, mensagem?: string): string | null {
  const d = onlyDigits(v);
  if (d.length < 10) return null;
  const base = `https://wa.me/${d.length <= 11 ? `55${d}` : d}`;
  return mensagem ? `${base}?text=${encodeURIComponent(mensagem)}` : base;
}

export const WhatsAppIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" />
  </svg>
);

/**
 * Telefone formatado + ícone do WhatsApp; o conjunto abre a conversa. Sem telefone: "—".
 * Bloco (flex, não inline-flex): sempre na linha de baixo do título do campo (pedido do usuário, 2026-11-30).
 * Ícone na cor do tema (text-primary) — mesmo padrão no BPM, OFC, CRM e SISFIN.
 */
export const TelefoneWhatsApp: React.FC<{ telefone: string | number | null | undefined; className?: string; mensagem?: string }> = ({ telefone, className, mensagem }) => {
  const link = linkWhatsApp(telefone, mensagem);
  if (!link) {
    return <span className={cn("block text-sm font-medium", className)}>{formatarTelefone(telefone) || "—"}</span>;
  }
  return (
    <a
      href={link}
      target="_blank"
      rel="noopener noreferrer"
      title="Abrir conversa no WhatsApp"
      // Dentro de cards clicáveis (NPS): abrir o WhatsApp não abre o card.
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      className={cn("flex items-center gap-1.5 text-sm font-medium text-foreground hover:text-primary transition-colors w-fit", className)}
    >
      <WhatsAppIcon className="h-4 w-4 text-primary shrink-0" />
      {formatarTelefone(telefone)}
    </a>
  );
};

/** Só o ícone (para dentro de um campo de telefone). Não renderiza sem telefone válido. */
export const BotaoWhatsApp: React.FC<{ telefone: string | number | null | undefined; className?: string }> = ({ telefone, className }) => {
  const link = linkWhatsApp(telefone);
  if (!link) return null;
  return (
    <a
      href={link}
      target="_blank"
      rel="noopener noreferrer"
      title="Abrir conversa no WhatsApp"
      onClick={(e) => e.stopPropagation()}
      className={cn("inline-flex items-center justify-center text-primary hover:opacity-80 transition-opacity", className)}
    >
      <WhatsAppIcon className="h-4 w-4" />
    </a>
  );
};
