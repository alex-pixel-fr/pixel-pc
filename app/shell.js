"use strict";
var dataBtn=document.getElementById("tabData"),msgBtn=document.getElementById("tabMessages");
var data=document.getElementById("frameData"),msg=document.getElementById("frameMessages");
function show(messages){
  data.classList.toggle("hidden",messages);msg.classList.toggle("hidden",!messages);
  dataBtn.classList.toggle("active",!messages);msgBtn.classList.toggle("active",messages);
  document.title=messages?"Pixel Messages — Mon Pixel":"Mon Pixel";
}
dataBtn.addEventListener("click",function(){show(false);});
msgBtn.addEventListener("click",function(){show(true);});
