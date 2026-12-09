import React, { useState, useEffect, useMemo } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Button } from '@/components/ui/button';
import { Check, ChevronsUpDown, Bike } from 'lucide-react';
import { cn } from '@/lib/utils';
import { ANOS_MOTO } from '@/types/crm';
import { useMarcasModelos } from '@/hooks/useMarcasModelos';
import { fetchEstoqueUnificado, type EstoqueFonte } from '@/lib/estoqueMoto';
import AlertaDemonstracao from '@/components/estoque/AlertaDemonstracao';

interface EstoqueOption {
  id: string;
  tipo: EstoqueFonte;
  modelo: string;
  cor: string | null;
  placa: string | null;
  chassi: string | null;
  marca: string;
  is0km: boolean;
  isTestRide: boolean;
  empresaId: string | null;
  empresaNome: string | null;
  /** Moto em oficina: estoque "Serviço" (voltou pra preparação) ou O.S. aberta no ofc. */
  emOficina: boolean;
  /** Moto em demonstração: empresa que enviou (a NF-e de venda fica bloqueada). */
  demonstracaoEmpresa: string | null;
}

interface Props {
  origemMoto: string;
  setOrigemMoto: (v: string) => void;
  marcaId: string;
  setMarcaId: (v: string) => void;
  modeloId: string;
  setModeloId: (v: string) => void;
  ano: string;
  setAno: (v: string) => void;
  estoqueMotoId: string;
  setEstoqueMotoId: (v: string) => void;
  estoqueTipo?: string;
  setEstoqueTipo?: (v: string) => void;
  loja?: string;
  chassi?: string;
  setChassi?: (v: string) => void;
  disabled?: boolean;
  /** Empresa (CNPJ) do atendimento — filtra o picker pra só mostrar motos da
   * MESMA empresa, evitando reservar/vender moto de outro CNPJ (a NF de
   * venda seria emitida com o CNPJ errado). */
  empresaId?: string;
  /** Empresas que faturam pela loja do atendimento (loja 299 pela MMATOS e pela
   * FAG, desde 2026-11-04). Seminova de qualquer uma delas aparece no picker;
   * escolher uma de outra empresa troca a empresa do atendimento (onEmpresaDaMoto). */
  empresasDaLoja?: Set<string>;
  onEmpresaDaMoto?: (empresaId: string) => void;
}

const MotoCompraSection: React.FC<Props> = ({
  origemMoto, setOrigemMoto, marcaId, setMarcaId, modeloId, setModeloId, ano, setAno,
  estoqueMotoId, setEstoqueMotoId, estoqueTipo, setEstoqueTipo, loja, chassi = '', setChassi, disabled, empresaId,
  empresasDaLoja, onEmpresaDaMoto,
}) => {
  const { marcas, getModelosByMarcaId, marcaIdByNome, loading } = useMarcasModelos();
  const modelos = getModelosByMarcaId(marcaId);

  const isDucati = (loja || '').toLowerCase().startsWith('ducati');
  // 0km Test-Ride é vendida só pelas lojas 299 de seminovas (pedido do usuário, 2026-11-24) —
  // conta como seminova da loja que vendeu (299i, 299s, 299p, 299f e Aventura). Não aparece nas lojas Ducati.
  const vendeTestRide = ['299i', '299s', '299p', '299f', 'aventura'].includes((loja || '').trim().toLowerCase());
  const ducatiMarcaId = marcaIdByNome('DUCATI');
  const ducatiModelos = getModelosByMarcaId(ducatiMarcaId);

  const [estoque, setEstoque] = useState<EstoqueOption[]>([]);
  const [loadingEstoque, setLoadingEstoque] = useState(false);

  useEffect(() => {
    if (origemMoto !== 'estoque') return;

    let isMounted = true;

    const loadEstoque = async () => {
      setLoadingEstoque(true);

      try {
        const flatten = (m: any): EstoqueOption => ({
          id: m.id,
          tipo: m.fonte,
          marca: m.marca ?? null,
          modelo: m.modelo ?? null,
          cor: m.cor ?? null,
          placa: m.placa ?? null,
          chassi: m.chassi ?? null,
          is0km: m.fonte === '0km',
          isTestRide: m.tipo_unidade === 'test_ride',
          empresaId: m.empresa_id ?? null,
          empresaNome: m.empresa ?? null,
          emOficina: m.status === 'servico' || m.situacao_avaliacao === 'oficina',
          demonstracaoEmpresa: m.demonstracao_empresa ?? null,
        });

        // Disponíveis + em "Serviço" (moto do estoque que voltou pra
        // preparação/oficina): pode ser escolhida e marcada como sinal/vendida
        // mesmo na oficina — pedido do usuário, 2026-10-16. A conclusão da
        // preparação só volta pra "disponível" se ainda estiver em "Serviço"
        // (PreparacaoProcessoDialog), então não desfaz o sinal/venda.
        const disponiveis = await fetchEstoqueUnificado({ statuses: ['disponivel', 'servico'] });
        // Loja Ducati só oferece estoque de 0km; loja 299 só seminovas. Só
        // mostra moto da MESMA empresa (CNPJ) do atendimento — reservar/
        // vender moto de outra empresa gera risco de a NF de venda sair com
        // o CNPJ errado (achado real 2026-09-30).
        // Em "Serviço" já vendida/reservada em outro atendimento (o status segue
        // "Serviço" até a conclusão da oficina) não aparece pra um novo atendimento.
        // Loja 299 que fatura por mais de uma empresa (MMATOS e FAG): mostra as
        // seminovas de todas elas — a escolha troca a empresa do atendimento, e a
        // NF de venda sai pelo CNPJ dono da moto.
        const empresasAceitas = !isDucati && empresasDaLoja && empresasDaLoja.size > 1 ? empresasDaLoja : null;
        let options = disponiveis
          .filter((m: any) => !(m.status === 'servico' && m.atendimento_venda_id && m.id !== estoqueMotoId))
          .map(flatten)
          // Ducati: só 0km nova (Test-Ride não aparece nas lojas Ducati, pedido do usuário 2026-11-24);
          // 299i/299s/299p/299f/Aventura: seminovas + Test-Ride.
          .filter((o) => (isDucati ? o.is0km && !o.isTestRide : !o.is0km || (vendeTestRide && o.isTestRide)))
          .filter((o) => !empresaId || o.empresaId === empresaId || (!!empresasAceitas && !!o.empresaId && empresasAceitas.has(o.empresaId)));

        // Mantem a moto ja selecionada mesmo que nao esteja mais "disponivel".
        if (estoqueMotoId && !options.some((item) => item.id === estoqueMotoId)) {
          const [sel] = await fetchEstoqueUnificado({
            // Loja 299 com Test-Ride selecionada: a moto está em estoque_motos_novas.
            ids: [{ id: estoqueMotoId, tipo: isDucati || estoqueTipo === '0km' ? '0km' : 'seminova' }],
          });
          if (sel) options = [flatten(sel), ...options];
        }

        options.sort((a, b) => `${a.marca} ${a.modelo}`.localeCompare(`${b.marca} ${b.modelo}`));

        if (isMounted) {
          setEstoque(options);
        }
      } finally {
        if (isMounted) {
          setLoadingEstoque(false);
        }
      }
    };

    loadEstoque();

    return () => {
      isMounted = false;
    };
  }, [origemMoto, isDucati, vendeTestRide, estoqueMotoId, estoqueTipo, empresaId, empresasDaLoja]);

  // Várias empresas no picker: identifica de qual CNPJ é cada moto.
  const variasEmpresas = new Set(estoque.map((e) => e.empresaId).filter(Boolean)).size > 1;

  const formatEstoqueLabel = (item?: EstoqueOption | null) => {
    if (!item) return 'Moto não encontrada';

    const parts = [item.modelo || 'Sem modelo cadastrado'];
    if (item.cor) parts.push(item.cor);
    // Ducati (só 0km): MODELO - COR - CHASSI (chassi completo).
    if (isDucati) {
      if (item.chassi) parts.push(item.chassi);
      // Test-ride emplacada: placa também ajuda a achar a moto.
      if (item.placa) parts.push(item.placa.replace(/-/g, ''));
    } else if (item.placa) {
      // Motos 0km costumam nao ter placa ainda; sem um identificador distinto,
      // varias unidades do mesmo modelo/cor ficam indistinguiveis na lista.
      parts.push(item.placa.replace(/-/g, ''));
    } else if (item.chassi) {
      parts.push(`Chassi ${item.chassi.slice(-6)}`);
    } else {
      parts.push(`Nº ${item.id.slice(0, 6)}`);
    }
    const label = parts.join(' - ').toUpperCase();
    return item.emOficina ? `${label} (EM OFICINA)` : label;
  };

  const sortedEstoque = useMemo(() =>
    [...estoque].sort((a, b) => formatEstoqueLabel(a).localeCompare(formatEstoqueLabel(b))),
    [estoque]
  );

  const [comboOpen, setComboOpen] = useState(false);
  const selectedItem = estoque.find(e => e.id === estoqueMotoId);
  const selectedLabel = estoqueMotoId
    ? (selectedItem ? formatEstoqueLabel(selectedItem) : 'Moto selecionada (indisponível)')
    : null;

  const handleChassiChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value.replace(/[^a-zA-Z0-9]/g, '').slice(0, 17).toUpperCase();
    setChassi?.(val);
  };

  // Seletor "Origem da Moto" (Estoque / Externo) — compartilhado entre o layout
  // padrão e o da Ducati.
  const origemSelect = (
    <div className="space-y-1.5">
      <Label>Origem da Moto</Label>
      <Select value={origemMoto} onValueChange={(v) => {
        setOrigemMoto(v);
        setEstoqueMotoId('');
        setEstoqueTipo?.('');
        setMarcaId('');
        setModeloId('');
        setAno('');
        setChassi?.('');
      }} disabled={disabled}>
        <SelectTrigger><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="estoque">Estoque</SelectItem>
          <SelectItem value="externo">Externo</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );

  // Combobox de seleção da moto do estoque — compartilhado. Na Ducati a lista já
  // vem só com 0km e o label sai como MODELO - COR - CHASSI (ver formatEstoqueLabel).
  const estoquePicker = (
    <div className="space-y-1.5">
      <Label>Moto do Estoque *</Label>
      <Popover open={disabled ? false : comboOpen} onOpenChange={disabled ? undefined : setComboOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            role="combobox"
            aria-expanded={comboOpen}
            className="w-full justify-between font-normal"
            disabled={disabled}
          >
            {loadingEstoque ? "Carregando..." : selectedLabel || "Buscar moto..."}
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
          <Command>
            <CommandInput placeholder={isDucati ? "Buscar por modelo, cor ou chassi..." : "Buscar por modelo, cor ou placa..."} />
            <CommandList>
              <CommandEmpty>Nenhuma moto encontrada.</CommandEmpty>
              <CommandGroup>
                {sortedEstoque.map(item => (
                  <CommandItem
                    key={item.id}
                    value={item.id}
                    keywords={[formatEstoqueLabel(item)]}
                    onSelect={() => {
                      setEstoqueMotoId(item.id);
                      setEstoqueTipo?.(item.tipo);
                      if (item.empresaId && item.empresaId !== empresaId) onEmpresaDaMoto?.(item.empresaId);
                      setComboOpen(false);
                    }}
                  >
                    <Check className={cn("mr-2 h-4 w-4", estoqueMotoId === item.id ? "opacity-100" : "opacity-0")} />
                    {formatEstoqueLabel(item)}
                    {variasEmpresas && item.empresaNome && (
                      <span className="ml-2 text-[10px] font-semibold text-muted-foreground uppercase">{item.empresaNome}</span>
                    )}
                    {item.is0km && (
                      <span className={`ml-2 text-[10px] font-semibold ${item.isTestRide ? 'text-orange-600' : 'text-primary'}`}>
                        {item.isTestRide ? 'TEST-RIDE' : '0KM'}
                      </span>
                    )}
                    {item.demonstracaoEmpresa && (
                      <span className="ml-2 text-[10px] font-semibold text-destructive">DEMONSTRAÇÃO</span>
                    )}
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      <AlertaDemonstracao empresa={selectedItem?.demonstracaoEmpresa} />
    </div>
  );

  // Ducati-specific layout
  if (isDucati) {
    return (
      <Card className={disabled ? 'opacity-60' : ''}>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Bike className="h-4 w-4 text-primary" /> Moto de Interesse (Ducati)
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {disabled && (
            <p className="text-sm text-destructive font-medium">
              ⚠ Moto de interesse bloqueada. Para alterar, marque o atendimento como "Perdido" primeiro.
            </p>
          )}
          {origemSelect}
          {origemMoto === 'estoque' ? estoquePicker : (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <Label>Modelo *</Label>
                <Select
                  value={modeloId}
                  onValueChange={(v) => { if (ducatiMarcaId) setMarcaId(ducatiMarcaId); setModeloId(v); }}
                  disabled={disabled}
                >
                  <SelectTrigger><SelectValue placeholder={loading ? "Carregando..." : "Selecione"} /></SelectTrigger>
                  <SelectContent>
                    {ducatiModelos.map(m => <SelectItem key={m.id} value={m.id}>{m.nome}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Ano Modelo *</Label>
                <Select value={ano} onValueChange={setAno} disabled={disabled}>
                  <SelectTrigger><SelectValue placeholder="Selecione" /></SelectTrigger>
                  <SelectContent>{ANOS_MOTO.map(a => <SelectItem key={a} value={a}>{a}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Chassi</Label>
                <Input
                  value={chassi}
                  onChange={handleChassiChange}
                  placeholder="Ex: 9BWZZZ377VT004251"
                  maxLength={17}
                  minLength={6}
                  disabled={disabled}
                />
                {chassi && (chassi.length < 6 || chassi.length > 17) && (
                  <p className="text-xs text-destructive">Chassi deve ter entre 6 e 17 caracteres</p>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className={disabled ? 'opacity-60' : ''}>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <Bike className="h-4 w-4 text-primary" /> Moto de Interesse (Compra)
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {disabled && (
          <p className="text-sm text-destructive font-medium">
            ⚠ Moto de interesse bloqueada. Para alterar, marque o atendimento como "Perdido" primeiro.
          </p>
        )}
        {origemSelect}
        {origemMoto === 'estoque' ? estoquePicker : (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <Label>Marca *</Label>
              <Select value={marcaId} onValueChange={(v) => { setMarcaId(v); setModeloId(''); }} disabled={disabled}>
                <SelectTrigger><SelectValue placeholder={loading ? "Carregando..." : "Selecione"} /></SelectTrigger>
                <SelectContent>{marcas.map(m => <SelectItem key={m.id} value={m.id}>{m.nome}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Modelo *</Label>
              <Select value={modeloId} onValueChange={setModeloId} disabled={disabled || !marcaId}>
                <SelectTrigger><SelectValue placeholder={marcaId ? "Selecione" : "Selecione a marca primeiro"} /></SelectTrigger>
                <SelectContent>{modelos.map(m => <SelectItem key={m.id} value={m.id}>{m.nome}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Ano Modelo *</Label>
              <Select value={ano} onValueChange={setAno} disabled={disabled}>
                <SelectTrigger><SelectValue placeholder="Selecione" /></SelectTrigger>
                <SelectContent>{ANOS_MOTO.map(a => <SelectItem key={a} value={a}>{a}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
};

export default MotoCompraSection;
