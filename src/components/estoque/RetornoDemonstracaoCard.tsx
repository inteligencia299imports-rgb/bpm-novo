import React, { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { ArrowLeft, CheckCircle2, ExternalLink, Loader2, RefreshCw } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { toast } from 'sonner';
import { extrairErroFuncao } from '@/lib/edgeFunctionError';

type Ambiente = 'homologacao' | 'producao';
type Passo = 1 | 2;
interface NfResumo {
  id: string;
  status: string;
  ambiente: Ambiente;
  numero: string | null;
  serie: string | null;
  caminho_danfe: string | null;
  erro_mensagem: string | null;
}

interface Props {
  fonte: '0km' | 'seminova';
  estoqueId: string;
  /** Empresa dona (que enviou a moto em demonstração). */
  empresaDona: string | null;
  /** Loja onde a moto está (empresa que emite o retorno). */
  loja: string | null;
  /** Pode emitir/cancelar (administrativo, gerente, master). */
  podeEmitir: boolean;
  onConcluido?: () => void;
}

const PASSOS: Record<Passo, { titulo: (p: Props) => string; descricao: string }> = {
  1: { titulo: (p) => `1. Retorno da demonstração (${p.loja || 'loja atual'})`, descricao: 'CFOP 5913/6913, referenciando a NF-e da remessa.' },
  2: { titulo: (p) => `2. Entrada do retorno (${p.empresaDona || 'empresa dona'})`, descricao: 'CFOP 1913/2913, referenciando o retorno.' },
};

/**
 * Retorno da moto em demonstração (pedido do usuário, 2026-12-09), dentro do pop-up Transferir.
 * A empresa dona vende direto ao cliente final: antes, a loja onde a moto está devolve a
 * demonstração (passo 1) e a dona registra a entrada (passo 2). Com o passo 2 em produção, a
 * NF-e de venda libera e sai pelo CNPJ da dona. Emissão: emitir-nfe-retorno-demonstracao.
 */
const RetornoDemonstracaoCard: React.FC<Props> = (props) => {
  const { fonte, estoqueId, podeEmitir, onConcluido } = props;
  const [nfs, setNfs] = useState<Record<string, NfResumo | null>>({});
  // Operação ainda não realizada em produção: homologação obrigatória antes (validar com o contador).
  const [exigeHomologacao, setExigeHomologacao] = useState<Record<number, boolean>>({});
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [cancelando, setCancelando] = useState<{ passo: Passo; ambiente: Ambiente } | null>(null);
  const [justificativa, setJustificativa] = useState('');

  const chamar = useCallback(async (acao: string, passo: Passo, ambiente: Ambiente, extra: Record<string, unknown> = {}) => {
    const { data, error } = await supabase.functions.invoke('emitir-nfe-retorno-demonstracao', {
      body: { acao, passo, ambiente, fonte, estoque_id: estoqueId, ...extra },
    });
    if (error || (data as any)?.error) {
      if ((data as any)?.nfe) setNfs((s) => ({ ...s, [`${passo}-${ambiente}`]: (data as any).nfe }));
      throw new Error((data as any)?.error || await extrairErroFuncao(error, 'Falha na NF-e do retorno'));
    }
    setNfs((s) => ({ ...s, [`${passo}-${ambiente}`]: (data as any)?.nfe ?? null }));
    if (typeof (data as any)?.exige_homologacao === 'boolean') {
      setExigeHomologacao((s) => ({ ...s, [passo]: (data as any).exige_homologacao }));
    }
    return (data as any)?.nfe as NfResumo | null;
  }, [fonte, estoqueId]);

  const carregar = useCallback(async () => {
    await Promise.all(([1, 2] as Passo[]).flatMap((p) => (['homologacao', 'producao'] as Ambiente[])
      .map((a) => chamar('consultar', p, a).catch(() => null))));
  }, [chamar]);
  useEffect(() => { carregar(); }, [carregar]);

  const executar = async (acao: 'emitir' | 'cancelar', passo: Passo, ambiente: Ambiente) => {
    setOcupado(`${acao}-${passo}-${ambiente}`);
    try {
      const nf = await chamar(acao, passo, ambiente, acao === 'cancelar' ? { justificativa } : {});
      if (acao === 'cancelar') {
        toast.success('NF-e cancelada');
        setCancelando(null);
        setJustificativa('');
      } else if (nf?.status === 'processada') {
        toast.success(`NF-e autorizada (nº ${nf.numero})`);
      } else {
        toast.info('NF-e enviada; aguardando a SEFAZ. Use Atualizar.');
      }
      if (passo === 2 && ambiente === 'producao') onConcluido?.();
    } catch (e: any) {
      toast.error(e?.message || 'Erro na NF-e do retorno');
    } finally {
      setOcupado(null);
    }
  };

  const nfDe = (p: Passo, a: Ambiente) => nfs[`${p}-${a}`] ?? null;
  const autorizada = (p: Passo, a: Ambiente) => nfDe(p, a)?.status === 'processada';
  const concluido = autorizada(2, 'producao');

  const linhaNf = (p: Passo, a: Ambiente) => {
    const nf = nfDe(p, a);
    if (!nf) return null;
    const cor = nf.status === 'processada' ? (a === 'producao' ? 'text-emerald-600' : 'text-orange-600')
      : nf.status === 'erro' ? 'text-destructive' : 'text-muted-foreground';
    return (
      <div className="flex items-center justify-between gap-2 rounded border p-2 text-xs">
        <span className="text-muted-foreground">{a === 'producao' ? 'Produção' : 'Homologação'}</span>
        <span className={`font-medium ${cor}`}>
          {nf.status === 'processada' ? `Nº ${nf.numero || '-'} • Série ${nf.serie || '-'}`
            : nf.status === 'cancelada' ? 'Cancelada'
            : nf.status === 'erro' ? (nf.erro_mensagem || 'Erro na emissão')
            : 'Processando…'}
        </span>
        <div className="flex items-center gap-1">
          {nf.caminho_danfe && nf.status === 'processada' && (
            <a href={nf.caminho_danfe} target="_blank" rel="noreferrer" className="text-primary hover:opacity-80" title="DANFE">
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
          {nf.status === 'processando_itens' && (
            <Button variant="ghost" size="sm" className="h-6 px-2" onClick={() => chamar('consultar', p, a).catch(() => null)}>
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
          )}
          {podeEmitir && nf.status === 'processada' && !(p === 1 && autorizada(2, a)) && (
            <Button variant="ghost" size="sm" className="h-6 px-2 text-destructive" onClick={() => setCancelando({ passo: p, ambiente: a })}>
              Cancelar
            </Button>
          )}
        </div>
      </div>
    );
  };

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-2">
          <ArrowLeft className="h-4 w-4 text-primary" /> Retorno da demonstração
          {concluido && (
            <Badge variant="outline" className="gap-1.5 border-emerald-500/40 text-emerald-600">
              <CheckCircle2 className="h-3.5 w-3.5" /> Venda liberada
            </Badge>
          )}
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          A venda ao cliente final é feita pela {props.empresaDona || 'empresa dona'}. Antes, emita o retorno da demonstração;
          com a entrada do retorno autorizada em produção, a NF-e de venda libera e sai pelo CNPJ da {props.empresaDona || 'empresa dona'}.
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        {([1, 2] as Passo[]).map((p) => {
          // Produção: passo anterior autorizado em produção e, em operação nunca realizada, este
          // passo autorizado antes em homologação.
          const homologacaoPendente = (a: Ambiente) => a === 'producao' && exigeHomologacao[p] !== false && !autorizada(p, 'homologacao');
          const anteriorOk = (a: Ambiente) => (p === 1 || autorizada(1, a)) && !homologacaoPendente(a);
          const motivo = (a: Ambiente) => (p !== 1 && !autorizada(1, a))
            ? `Emita antes o passo 1 em ${a === 'producao' ? 'produção' : 'homologação'}`
            : homologacaoPendente(a) ? 'Operação ainda não realizada: emita antes em homologação e valide com o contador' : undefined;
          return (
            <div key={p} className="space-y-1.5 rounded-lg border p-3">
              <p className="text-sm font-medium">{PASSOS[p].titulo(props)}</p>
              <p className="text-xs text-muted-foreground">{PASSOS[p].descricao}</p>
              {exigeHomologacao[p] && !autorizada(p, 'producao') && (
                <p className="text-xs text-amber-700">
                  Operação ainda não realizada em produção: emita em homologação, valide o XML com o contador e só depois emita em produção.
                </p>
              )}
              {linhaNf(p, 'homologacao')}
              {linhaNf(p, 'producao')}
              {podeEmitir && (
                <div className="flex flex-wrap justify-end gap-2 pt-1">
                  {(['homologacao', 'producao'] as Ambiente[]).map((a) => (
                    !autorizada(p, a) && nfDe(p, a)?.status !== 'processando_itens' && (
                      <Button
                        key={a}
                        size="sm"
                        variant={a === 'producao' ? 'default' : 'outline'}
                        disabled={!anteriorOk(a) || !!ocupado}
                        title={motivo(a)}
                        onClick={() => executar('emitir', p, a)}
                      >
                        {ocupado === `emitir-${p}-${a}` && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
                        Emitir em {a === 'producao' ? 'produção' : 'homologação'}
                      </Button>
                    )
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {cancelando && (
          <div className="space-y-2 rounded-lg border border-destructive/40 p-3">
            <p className="text-sm font-medium">Cancelar a NF-e do passo {cancelando.passo} ({cancelando.ambiente === 'producao' ? 'produção' : 'homologação'})</p>
            <Textarea
              value={justificativa}
              onChange={(e) => setJustificativa(e.target.value)}
              placeholder="Justificativa (15 a 255 caracteres)"
              rows={2}
            />
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="outline" onClick={() => { setCancelando(null); setJustificativa(''); }} disabled={!!ocupado}>Voltar</Button>
              <Button
                size="sm"
                variant="destructive"
                disabled={justificativa.trim().length < 15 || !!ocupado}
                onClick={() => executar('cancelar', cancelando.passo, cancelando.ambiente)}
              >
                {ocupado?.startsWith('cancelar') && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />} Cancelar NF-e
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
};

export default RetornoDemonstracaoCard;
