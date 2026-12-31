import {test,expect} from "vitest"
import {inventory} from "@/lib/docker-keys"

test("maps Docker keys per object and never combines mixed responses", () => {
 const row={i:"i",n:"app",s:"running",g:"app:1",p:[{a:"::1",u:8080,d:80,y:"tcp"}]}
 const page={q:"ready",v:"vv",c:[row]}
 const long={status:"ready",version:"vv",containers:[{id:"i",name:"app",state:"running",image:"app:1",ports:[{IP:"::1",PublicPort:8080,PrivatePort:80,Type:"tcp"}]}]}
 expect(inventory(page)).toEqual(long)
 expect(()=>inventory(long)).toThrow()
 expect(inventory({z:[{i:1,n:"host",...page}]})).toEqual({nodes:[{id:1,name:"host",...long}]})
 expect(()=>inventory({...page,status:"ready"})).toThrow()
 expect(()=>inventory({...long,c:[row]})).toThrow()
 expect(()=>inventory({...page,c:[{...row,id:"collision"}]})).toThrow()
})
