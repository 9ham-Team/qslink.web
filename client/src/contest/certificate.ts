export const formats = {
  a4: { label: 'A4 PDF', mime: 'application/pdf', suffix: 'A4.pdf', ext: 'pdf' },
  png: { label: '300 dpi PNG', mime: 'image/png', suffix: '300dpi.png', ext: 'png' },
  print: { label: '印刷 PDF（出血 3 mm）', mime: 'application/pdf', suffix: '印刷版_出血3mm.pdf', ext: 'pdf' },
  web: { label: '网页版 JPG', mime: 'image/jpeg', suffix: '网页版1600.jpg', ext: 'jpg' },
  preview: { label: '预览 PNG', mime: 'image/png', suffix: '预览.png', ext: 'png' },
};
export type Format = keyof typeof formats;
