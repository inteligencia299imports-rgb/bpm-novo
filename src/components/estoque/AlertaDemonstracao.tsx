import { AlertTriangle } from 'lucide-react';

/**
 * Alerta roxo de moto em demonstração (pedido do usuário, 2026-12-09): a moto está
 * na loja de destino, mas continua sendo da empresa que enviou, e a NF-e de venda
 * fica bloqueada até o administrativo concluir a transferência definitiva.
 * Aparece em toda tela que mostra a moto (Estoque, Atendimento, Venda, Pós-Venda).
 */
export function AlertaDemonstracao({ empresa, className = '' }: { empresa?: string | null; className?: string }) {
  if (!empresa) return null;
  return (
    <div className={`flex items-start gap-1.5 text-xs text-purple-700 font-medium bg-purple-500/10 border border-purple-500/30 rounded p-2 ${className}`}>
      <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
      <span>
        Moto em demonstração enviada pela empresa {empresa}. Em caso de negociação, solicite ao setor
        administrativo a transferência definitiva.
      </span>
    </div>
  );
}

export default AlertaDemonstracao;
