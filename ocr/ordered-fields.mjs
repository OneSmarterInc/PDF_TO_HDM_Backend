const key=field=>`${field.page}:${field.index}`;

// Bound work ahead of the visible field. Completion order never changes the
// order in which readers' comparisons are published to the user.
export class OrderedFieldWindow {
  constructor(fields,width=2){
    if(!Number.isInteger(width)||width<1||width>2)throw Error('Invalid field window');
    this.fields=fields;this.width=width;this.started=0;this.published=0;this.released=new Set();
  }
  start(field){
    if(!this.fields[this.started]||key(this.fields[this.started])!==key(field))throw Error('Unexpected field start');
    if(this.started-this.published>=this.width)throw Error('Field window exceeded');
    this.started++;
  }
  drain(publish){
    while(this.published<this.started&&publish(this.fields[this.published]))this.published++;
  }
  release(localReady){
    const field=this.fields[this.started-1];
    if(!field||this.released.has(key(field))||!localReady(field))return null;
    const last=this.started===this.fields.length;
    if(last?this.published!==this.started:this.started-this.published>=this.width)return null;
    this.released.add(key(field));return field;
  }
  get active(){return this.fields[this.published];}
}
