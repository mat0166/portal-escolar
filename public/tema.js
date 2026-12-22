// Aplica o tema escolhido antes de a tela aparecer (evita o "piscar").
try {
  const t = localStorage.getItem('tema');
  if (t === 'claro' || t === 'escuro') document.documentElement.dataset.tema = t;
} catch {}
