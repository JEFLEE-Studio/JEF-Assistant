export const VAULT_IMAGE_LIMIT=4*1024*1024,VAULT_IMAGES_TOTAL=12*1024*1024;
export function validateVaultImages(images=[]){
 if(!Array.isArray(images)||images.length>6)throw Error('每条资料最多保存6张截图');let total=0;const ids=new Set();
 return images.map(image=>{
  if(!image||typeof image.id!=='string'||!/^[a-zA-Z0-9-]{1,64}$/.test(image.id)||ids.has(image.id)||typeof image.data!=='string'||!image.data.length||image.data.length>Math.ceil(VAULT_IMAGE_LIMIT/3)*4||image.data.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(image.data))throw Error('截图格式无效');
  ids.add(image.id);const size=image.data.length*3/4-(image.data.endsWith('==')?2:image.data.endsWith('=')?1:0);total+=size;
  if(size>VAULT_IMAGE_LIMIT||total>VAULT_IMAGES_TOTAL)throw Error('每张截图最多4MB，每条资料截图合计最多12MB');
  const head=Uint8Array.from(atob(image.data.slice(0,48)),c=>c.charCodeAt(0)),text=String.fromCharCode(...head);
  const detected=head[0]===137&&text.slice(1,4)==='PNG'&&head[4]===13&&head[5]===10?'image/png':head[0]===255&&head[1]===216&&head[2]===255?'image/jpeg':/^GIF8[79]a/.test(text)?'image/gif':text.startsWith('RIFF')&&text.slice(8,12)==='WEBP'?'image/webp':null;
  if(!detected||detected!==image.mime)throw Error('仅支持PNG、JPEG、GIF或WebP图片，不支持SVG等可执行格式');
  return {id:image.id,mime:detected,data:image.data};
 });
}
