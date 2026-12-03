import source from '../static/argus-mark.svg';

let template: SVGSVGElement | undefined;

export function argusMark(loading = false): SVGSVGElement {
  template ??= new DOMParser().parseFromString(source, 'image/svg+xml').querySelector('svg')!;
  const mark = document.importNode(template, true);
  if (loading) {
    mark.classList.add('is-loading');
    mark.setAttribute('viewBox', '0 0 96 96');
  }
  return mark;
}
