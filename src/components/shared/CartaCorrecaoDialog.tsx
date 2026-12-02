import React, { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert';
import { FilePenLine, Loader2, AlertTriangle, ExternalLink } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { toast } from 'sonner';
import { extrairErroFuncao } from '@/lib/edgeFunctionError';

/**
 * Botão "Carta Correção" + pop-up para enviar uma Carta de Correção Eletrônica
 * (CC-e) à SEFAZ para uma NF-e já autorizada. Texto de 15 a 1000 caracteres.
 * A SEFAZ NÃO aceita CC-e para: valores/base de cálculo/alíquotas/imposto,
 * dados do remetente ou destinatário que mudem quem é a parte (razão social,
 * CNPJ/CPF), e data de emissão ou de saída. Fica disponível a qualquer tempo
 * enquanto a NF estiver autorizada (diferente do cancelamento, que é 24h).
 * Histórico das cartas em nfe_cartas_correcao.
 */

const MIN = 15;
const MAX = 1000;

interface Props {
  nfeId: string;
  numero?: string | null;
  className?: string;
}

interface Carta {
  id: string;
  numero: number | null;
  texto: string;
  created_at: string;
  created_by_name: string | null;
  caminho_pdf: string | null;
}

const CartaCorrecaoDialog: React.FC<Props> = ({ nfeId, numero, className }) => {
  const [open, setOpen] = useState(false);
  const [texto, setTexto] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [cartas, setCartas] = useState<Carta[]>([]);

  const carregar = async () => {
    const { data } = await supabase
      .from('nfe_cartas_correcao' as any)
      .select('id, numero, texto, created_at, created_by_name, caminho_pdf')
      .eq('nfe_entrada_id', nfeId)
      .order('created_at', { ascending: false });
    setCartas((data as any[]) || []);
  };

  useEffect(() => {
    if (open) carregar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, nfeId]);

  const len = texto.trim().length;
  const valido = len >= MIN && len <= MAX;

  const enviar = async () => {
    setErro(null);
    setEnviando(true);
    try {
      const { data, error } = await supabase.functions.invoke('carta-correcao-nfe', {
        body: { nfe_id: nfeId, correcao: texto.trim() },
      });
      if (error || data?.error) {
        setErro(data?.error || (await extrairErroFuncao(error, 'Falha ao enviar a carta de correção')));
        return;
      }
      toast.success(`Carta de Correção${data?.carta?.numero ? ` nº ${data.carta.numero}` : ''} autorizada pela SEFAZ.`);
      setTexto('');
      await carregar();
    } catch (e: any) {
      setErro(e?.message || 'Erro ao enviar a carta de correção');
    } finally {
      setEnviando(false);
    }
  };

  return (
    <>
      <Button variant="outline" className={`gap-1.5 ${className ?? ''}`} onClick={() => setOpen(true)}>
        <FilePenLine className="h-4 w-4" /> Carta Correção
      </Button>

      <Dialog open={open} onOpenChange={(v) => { if (!v) { setTexto(''); setErro(null); } setOpen(v); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Carta de Correção {numero ? `— NF-e nº ${numero}` : ''}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 pt-1">
            <Alert>
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>O que a SEFAZ não aceita corrigir</AlertTitle>
              <AlertDescription className="text-xs">
                Valores, base de cálculo, alíquotas e impostos; razão social ou CNPJ/CPF do destinatário;
                data de emissão ou de saída. Para esses casos é preciso cancelar (até 24h) ou devolver a NF-e.
                Cada carta é definitiva e substitui o texto da anterior no mesmo campo.
              </AlertDescription>
            </Alert>

            <Label>Texto da correção</Label>
            <Textarea
              rows={5}
              value={texto}
              onChange={(e) => setTexto(e.target.value)}
              placeholder="Ex.: Onde se lê 'Cor: BRANCA', leia-se 'Cor: VERMELHA'."
              maxLength={MAX}
            />
            <p className={`text-[11px] ${valido || len === 0 ? 'text-muted-foreground' : 'text-destructive'}`}>
              {len}/{MAX} {len > 0 && len < MIN ? `— faltam ${MIN - len} caractere(s)` : '(mínimo 15)'}
            </p>
            {erro && (
              <p className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive whitespace-pre-wrap">
                {erro}
              </p>
            )}

            {cartas.length > 0 && (
              <div className="space-y-2 border-t pt-3">
                <p className="text-xs font-medium">Cartas já enviadas</p>
                <ul className="max-h-48 space-y-2 overflow-y-auto">
                  {cartas.map((c) => (
                    <li key={c.id} className="rounded-md border p-2 text-xs">
                      <div className="flex items-center justify-between gap-2 text-muted-foreground">
                        <span>
                          {c.numero ? `Carta nº ${c.numero} · ` : ''}
                          {new Date(c.created_at).toLocaleString('pt-BR')}
                          {c.created_by_name ? ` · ${c.created_by_name}` : ''}
                        </span>
                        {c.caminho_pdf && (
                          <a href={c.caminho_pdf} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
                            PDF <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                      <p className="mt-1 whitespace-pre-wrap">{c.texto}</p>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={enviando}>Fechar</Button>
            <Button onClick={enviar} disabled={!valido || enviando} className="gap-1.5">
              {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : <FilePenLine className="h-4 w-4" />}
              Enviar carta à SEFAZ
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};

export default CartaCorrecaoDialog;
