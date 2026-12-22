// Melhorias de uso. O portal é montado no servidor; aqui só há interação.
const raiz = document.documentElement;
const progresso = () => document.querySelector('.progresso')?.classList.add('ativo');

// ---------- formulários: confirmação, botão com carregamento e sem envio duplo ----------
const destravar = () => {
  document.querySelector('.progresso')?.classList.remove('ativo');
  document.querySelectorAll('form[data-enviando]').forEach((f) => { delete f.dataset.enviando; delete f.dataset.confirmado; });
  document.querySelectorAll('.carregando').forEach((b) => {
    b.classList.remove('carregando');
    b.removeAttribute('aria-busy');
    if (b.dataset.textoAntes) b.textContent = b.dataset.textoAntes;
  });
};
function recado(f, botao, texto) {
  f.querySelectorAll('.aviso-envio').forEach((a) => a.remove());
  const p = document.createElement('p');
  p.className = 'aviso critico largo aviso-envio';
  p.setAttribute('role', 'alert');
  p.textContent = texto;
  const perto = botao?.closest('.largo');
  if (perto && f.contains(perto)) perto.before(p);
  else f.append(p);
  p.scrollIntoView({ block: 'nearest' });
}
// envia sem sair da tela: se algo for recusado, o que foi digitado continua no lugar
async function enviar(f, botao) {
  const dados = new FormData(f);
  if (botao?.name) dados.append(botao.name, botao.value);
  let resposta;
  try {
    resposta = await fetch(f.getAttribute('action') || location.href, {
      method: 'POST',
      headers: { 'x-portal-form': '1' },
      body: f.enctype === 'multipart/form-data' ? dados : new URLSearchParams(dados),
    });
    const tipo = resposta.headers.get('content-type') ?? '';
    if (tipo.includes('json')) {
      const r = await resposta.json();
      if (r.ir) return location.assign(r.ir);
      destravar();
      return recado(f, botao, r.erro);
    }
    if (tipo.includes('html')) {
      // telas de resultado (ex.: link de acesso gerado) são mostradas sem recarregar
      const novo = new DOMParser().parseFromString(await resposta.text(), 'text/html');
      document.title = novo.title;
      document.body.replaceWith(document.adoptNode(novo.body));
      destravar();
      window.scrollTo(0, 0);
      return preparar();
    }
    throw new Error('resposta inesperada');
  } catch {
    destravar();
    recado(f, botao, resposta ? `O portal não aceitou o envio (${resposta.status}). O que você digitou continua aqui.` : 'Sem conexão. O que você digitou continua aqui; tente de novo.');
  }
}

document.addEventListener('submit', (e) => {
  const f = e.target;
  if (f.method === 'dialog' || e.defaultPrevented) return;
  if (f.dataset.enviando) return e.preventDefault();
  if (f.dataset.confirmar && !f.dataset.confirmado) {
    e.preventDefault();
    const botao = e.submitter;
    const janela = document.querySelector('dialog.confirmar');
    janela.querySelector('p').textContent = f.dataset.confirmar;
    janela.returnValue = 'nao';
    janela.addEventListener('close', () => {
      if (janela.returnValue !== 'sim') return;
      f.dataset.confirmado = '1';
      f.requestSubmit(botao);
    }, { once: true });
    return janela.showModal();
  }
  const botao = e.submitter ?? f.querySelector('button:not([type=button])');
  f.dataset.enviando = '1';
  if (botao) {
    botao.classList.add('carregando');
    botao.setAttribute('aria-busy', 'true');
    if (botao.dataset.carregando) { botao.dataset.textoAntes = botao.textContent; botao.textContent = botao.dataset.carregando; }
  }
  // download não troca de página: o botão precisa voltar sozinho
  if (f.hasAttribute('data-baixa')) return void setTimeout(destravar, 4000);
  progresso();
  if (f.method === 'post' && !f.hasAttribute('data-nativo')) {
    e.preventDefault();
    enviar(f, botao);
  }
});
// ao voltar pelo navegador, os botões destravam
window.addEventListener('pageshow', destravar);

document.addEventListener('click', async (e) => {
  const a = e.target.closest('a[href]');
  if (a && !e.defaultPrevented && !e.ctrlKey && !e.metaKey && !e.shiftKey && a.target !== '_blank' && !a.hasAttribute('download') && a.origin === location.origin
      && !/^\/arquivos\/|\/recibo|\/importar\/modelo\/|csv=1|exportar/.test(a.getAttribute('href')) && !a.getAttribute('href').startsWith('#')) progresso();

  const copiar = e.target.closest('[data-copiar]');
  if (copiar) {
    const antes = copiar.textContent;
    await navigator.clipboard.writeText(copiar.dataset.copiar);
    copiar.textContent = 'Copiado ✓';
    setTimeout(() => (copiar.textContent = antes), 2000);
  }
  if (e.target.closest('[data-imprimir]')) window.print();
  if (e.target.closest('[data-menu]')) document.body.classList.toggle('menu-aberto');
  if (e.target.closest('[data-tema-alternar]')) {
    const escuro = raiz.dataset.tema ? raiz.dataset.tema === 'escuro' : matchMedia('(prefers-color-scheme: dark)').matches;
    raiz.dataset.tema = escuro ? 'claro' : 'escuro';
    try { localStorage.setItem('tema', raiz.dataset.tema); } catch {}
  }
  document.querySelectorAll('details.conta[open]').forEach((d) => d.contains(e.target) || d.removeAttribute('open'));
});

function preparar() {
// ---------- mostrar senha ----------
document.querySelectorAll('input[data-ver]').forEach((i) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'ver';
  b.textContent = 'Mostrar';
  b.addEventListener('click', (e) => {
    e.preventDefault();
    i.type = i.type === 'password' ? 'text' : 'password';
    b.textContent = i.type === 'password' ? 'Mostrar' : 'Ocultar';
  });
  i.after(b);
});

// ---------- busca enquanto digita ----------
document.querySelectorAll('[data-busca]').forEach((caixa) => {
  const campo = caixa.querySelector('input[type=text]');
  const valor = caixa.querySelector('input[type=hidden]');
  const lista = caixa.querySelector('ul');
  let tempo, itens = [], marcado = -1;
  const fechar = () => { lista.hidden = true; campo.setAttribute('aria-expanded', 'false'); marcado = -1; };
  const validar = () => valor && campo.setCustomValidity(campo.value && !valor.value ? 'Escolha um item da lista.' : '');
  const escolher = (item) => {
    if (caixa.dataset.ir) { progresso(); location.href = caixa.dataset.ir + item.id; return; }
    campo.value = item.texto;
    valor.value = item.id;
    validar();
    fechar();
  };
  const desenhar = () => {
    lista.replaceChildren(...itens.map((item, n) => {
      const li = document.createElement('li');
      li.setAttribute('role', 'option');
      li.className = n === marcado ? 'marcado' : '';
      const nome = document.createElement('b');
      nome.textContent = item.texto;
      const extra = document.createElement('small');
      extra.textContent = item.detalhe ?? '';
      li.append(nome, extra);
      li.addEventListener('mousedown', (e) => { e.preventDefault(); escolher(item); });
      return li;
    }));
    if (!itens.length) {
      const li = document.createElement('li');
      li.textContent = 'Nada encontrado.';
      lista.append(li);
    }
    lista.hidden = false;
    campo.setAttribute('aria-expanded', 'true');
  };
  campo.addEventListener('input', () => {
    if (valor) { valor.value = ''; validar(); }
    clearTimeout(tempo);
    if (campo.value.trim().length < 2) return fechar();
    tempo = setTimeout(async () => {
      const r = await fetch(`${caixa.dataset.busca}?q=${encodeURIComponent(campo.value.trim())}`);
      if (!r.ok || !r.headers.get('content-type')?.includes('json')) return fechar();
      itens = await r.json();
      marcado = -1;
      desenhar();
    }, 220);
  });
  campo.addEventListener('keydown', (e) => {
    if (lista.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      marcado = (marcado + (e.key === 'ArrowDown' ? 1 : -1) + itens.length) % Math.max(1, itens.length);
      desenhar();
    } else if (e.key === 'Enter' && marcado >= 0) {
      e.preventDefault();
      escolher(itens[marcado]);
    } else if (e.key === 'Escape') fechar();
  });
  campo.addEventListener('blur', () => setTimeout(fechar, 150));
});

// ---------- envio de vários arquivos, um de cada vez ----------
document.querySelectorAll('form[data-lote]').forEach((f) => {
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const arquivos = [...f.querySelector('input[type=file]').files];
    const caixa = f.parentElement.querySelector('.envio-lote');
    const barra = caixa.querySelector('progress');
    const situacao = caixa.querySelector('p');
    const botao = f.querySelector('button');
    botao.disabled = true;
    caixa.hidden = false;
    barra.max = arquivos.length;
    let feitos = 0, falhas = 0;
    for (const arquivo of arquivos) {
      situacao.textContent = `Enviando ${feitos + 1} de ${arquivos.length}...`;
      const dados = new FormData(f);
      dados.set('arquivo', arquivo);
      let r = { ok: false, texto: 'Falha de conexão.' };
      try {
        const resposta = await fetch(f.action, { method: 'POST', body: dados, headers: { accept: 'application/json' } });
        r = resposta.headers.get('content-type')?.includes('json') ? await resposta.json() : { ok: false, texto: `Não foi aceito (${resposta.status}).` };
      } catch {}
      const li = document.createElement('li');
      li.className = r.ok ? 'bom' : 'critico';
      li.textContent = `${arquivo.name}: ${r.texto}`;
      caixa.querySelector('ul').append(li);
      barra.value = ++feitos;
      if (!r.ok) falhas++;
    }
    situacao.textContent = `${feitos - falhas} enviado(s), ${falhas} com problema.`;
    botao.disabled = false;
    f.reset();
  });
});

// ---------- fotos do celular são reduzidas antes de subir ----------
document.querySelectorAll('input[data-reduzir]').forEach((campo) => {
  campo.addEventListener('change', async () => {
    if (![...campo.files].some((f) => f.type.startsWith('image/'))) return;
    const novos = new DataTransfer();
    campo.setCustomValidity('Preparando as fotos, aguarde.');
    for (const foto of campo.files) {
      try {
        if (!foto.type.startsWith('image/')) throw new Error('não é foto');
        const imagem = await createImageBitmap(foto, { imageOrientation: 'from-image' });
        const escala = Math.min(1, 2000 / Math.max(imagem.width, imagem.height));
        const tela = document.createElement('canvas');
        tela.width = Math.round(imagem.width * escala);
        tela.height = Math.round(imagem.height * escala);
        const desenho = tela.getContext('2d');
        desenho.fillStyle = '#fff';
        desenho.fillRect(0, 0, tela.width, tela.height);
        desenho.drawImage(imagem, 0, 0, tela.width, tela.height);
        const menor = await new Promise((r) => tela.toBlob(r, 'image/jpeg', 0.8));
        novos.items.add(new File([menor], foto.name.replace(/\.[^.]*$/, '') + '.jpg', { type: 'image/jpeg' }));
      } catch {
        novos.items.add(foto);
      }
    }
    campo.files = novos.files;
    campo.setCustomValidity('');
  });
});

// ---------- importações grandes continuam sozinhas ----------
const continuar = document.querySelector('form[data-continuar]');
if (continuar) setTimeout(() => continuar.requestSubmit(), 600);

// ---------- quanto fica cada parcela, antes de salvar ----------
const reais = (centavos) => (centavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
document.querySelectorAll('form[data-previa="acordo"]').forEach((f) => {
  const saida = f.querySelector('[data-previa-saida]');
  const mostrar = () => {
    const digitado = f.elements.namedItem('total').value.replace(/[R$\s]/g, '');
    const texto = digitado.includes(',') ? digitado.replace(/\./g, '').replace(',', '.') : digitado;
    const soma = [...f.querySelectorAll('input[name=c]:checked')].reduce((s, i) => s + Number(i.dataset.centavos), 0);
    const total = digitado ? Math.round(Number(texto) * 100) : soma;
    const n = Number(f.elements.namedItem('parcelas').value);
    const base = Math.floor(total / n);
    const primeira = total - base * (n - 1);
    saida.textContent = !(total > 0 && Number.isInteger(n) && n >= 1 && n <= 36) ? 'Marque as cobranças para ver o valor das parcelas.'
      : n === 1 ? `1 parcela de ${reais(total)}`
      : primeira === base ? `${n}x de ${reais(base)} = ${reais(total)}`
      : `1ª de ${reais(primeira)} + ${n - 1}x de ${reais(base)} = ${reais(total)}`;
  };
  f.addEventListener('input', mostrar);
  f.addEventListener('change', mostrar);
  mostrar();
});
document.querySelectorAll('form[data-previa="mensalidade"]').forEach((f) => {
  const saida = f.querySelector('[data-previa-saida]');
  if (!saida) return;
  const mostrar = () => {
    const cheio = Number(f.elements.namedItem('turma').selectedOptions[0]?.dataset.centavos);
    const desconto = Number(f.elements.namedItem('desconto').value || 0);
    const n = Number(f.elements.namedItem('parcelas').value || 0);
    const valor = Math.round(cheio * (1 - desconto / 100));
    saida.textContent = !cheio ? 'Escolha a turma para ver o valor das parcelas.'
      : !(desconto >= 0 && desconto <= 100 && Number.isInteger(n) && n >= 0 && n <= 36) ? 'Use desconto de 0 a 100% e de 0 a 36 parcelas.'
      : !valor ? 'Bolsa integral: nenhuma cobrança será gerada.'
      : !n ? `Mensalidade de ${reais(valor)}. Nenhuma parcela será gerada.`
      : `${n}x de ${reais(valor)} = ${reais(valor * n)}${desconto ? ` (com ${desconto}% de desconto sobre ${reais(cheio)})` : ''}`;
  };
  f.addEventListener('input', mostrar);
  f.addEventListener('change', mostrar);
  mostrar();
});

// ---------- aluno novo dentro da matrícula ----------
document.querySelectorAll('details.bloco-novo').forEach((bloco) => {
  bloco.addEventListener('toggle', () => {
    if (!bloco.open) return;
    const caixa = bloco.closest('form').querySelector('[data-busca]');
    const [texto, id] = [caixa.querySelector('input[type=text]'), caixa.querySelector('input[type=hidden]')];
    if (id.value) return;
    const nome = bloco.querySelector('input[name=novo_nome]');
    nome.value ||= texto.value.trim();
    texto.value = '';
    texto.setCustomValidity('');
    nome.focus();
  });
});

// ---------- avisos somem sozinhos ----------
document.querySelectorAll('.toast').forEach((t) => setTimeout(() => t.classList.add('some'), 4500));
}
preparar();
