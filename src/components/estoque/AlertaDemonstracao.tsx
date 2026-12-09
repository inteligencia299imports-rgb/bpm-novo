import { AlertTriangle } from 'lucide-react';

/**
 * Alerta vermelho de moto em demonstração (pedido do usuário, 2026-12-09): a moto está
 * na loja de destino, mas continua sendo da empresa que enviou, e é ela que fatura a
 * venda ao cliente final (depois do retorno da demonstração, no pop-up Transferir).
 * Aparece em toda tela que mostra a moto (Estoque, Atendimento, Venda, Pós-Venda).
 */
export function AlertaDemonstracao({ empresa, className = '' }: { empresa?: string | null; className?: string }) {
  if (!empresa) return null;
  return (
    <div className={`flex items-start gap-1.5 text-xs text-destructive font-medium bg-destructive/10 border border-destructive/30 rounded p-2 ${className}`}>
      <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
      <span>
        Moto em demonstração da empresa {empresa}. A venda será faturada pela empresa {empresa}.
      </span>
    </div>
  );
}

export default AlertaDemonstracao;
