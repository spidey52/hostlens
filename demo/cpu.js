// busy for 2 s every 6 s
setInterval(() => {
  const end = Date.now() + 2000;
  let x = 0;
  while (Date.now() < end) x += Math.sqrt(x + 1);
  console.log('batch done');
}, 6000);
