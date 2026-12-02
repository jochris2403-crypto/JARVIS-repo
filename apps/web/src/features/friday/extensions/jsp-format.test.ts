import { describe, expect, it } from 'vitest';
import { formatJsp } from './jsp-format';

const opts = { indentSize: 2, useTabs: false };
const squash = (s: string) => s.replace(/\s/g, '');

const messy = `<%@ page contentType="text/html;charset=UTF-8" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<html>
<head>
<title>\${title}</title>
<style>
    body { margin: 0; }
      h1 { color: red; }
</style>
</head>
<body>
<div class="list"
data-x="1">
<c:forEach var="item" items="\${items}">
<c:if test="\${item.visible && item.count > 0}">
<li>\${item.name}</li>
</c:if>
</c:forEach>
<% if (user != null) { %>
<p>Hello <%= user.getName() %></p>
<% } else { %>
<a href="login.jsp">Sign in</a>
<% } %>
<%
   for (int i = 0; i < 3; i++) {
       out.println(i);
   }
%>
<%-- a JSP comment
     on two lines --%>
<pre>
   keep   this
</pre>
<br>
<img src="a.png"/>
</div>
</body>
</html>`;

describe('formatJsp', () => {
  const out = formatJsp(messy, opts);

  it('indents tags, JSTL and scriptlet blocks', () => {
    expect(out).toBe(`<%@ page contentType="text/html;charset=UTF-8" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<html>
  <head>
    <title>\${title}</title>
    <style>
      body { margin: 0; }
        h1 { color: red; }
    </style>
  </head>
  <body>
    <div class="list"
      data-x="1">
      <c:forEach var="item" items="\${items}">
        <c:if test="\${item.visible && item.count > 0}">
          <li>\${item.name}</li>
        </c:if>
      </c:forEach>
      <% if (user != null) { %>
        <p>Hello <%= user.getName() %></p>
      <% } else { %>
        <a href="login.jsp">Sign in</a>
      <% } %>
      <%
        for (int i = 0; i < 3; i++) {
            out.println(i);
        }
      %>
      <%-- a JSP comment
        on two lines --%>
      <pre>
   keep   this
</pre>
      <br>
      <img src="a.png"/>
    </div>
  </body>
</html>`);
  });

  it('only ever changes whitespace', () => {
    expect(squash(out)).toBe(squash(messy));
  });

  it('is idempotent', () => {
    expect(formatJsp(out, opts)).toBe(out);
    const tabs = formatJsp(messy, { indentSize: 4, useTabs: true });
    expect(formatJsp(tabs, { indentSize: 4, useTabs: true })).toBe(tabs);
  });

  it('leaves multi-line attribute values and textarea content alone', () => {
    const src = '<div>\n<a title="one\n      two">x</a>\n<textarea>\n  a\n</textarea>\n</div>';
    expect(formatJsp(src, opts)).toBe(
      '<div>\n  <a title="one\n      two">x</a>\n  <textarea>\n  a\n</textarea>\n</div>',
    );
  });

  it('copes with < inside EL and unclosed tags without going negative', () => {
    const src = '</div>\n<p>${a<b}</p>\n</span>\n<i>x</i>';
    const res = formatJsp(src, opts);
    expect(squash(res)).toBe(squash(src));
    expect(res.split('\n').every((l) => !l.startsWith(' '))).toBe(true);
  });
});
