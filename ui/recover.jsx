import React from 'react';

export class Recover extends React.Component {
  state={failed:false};
  static getDerivedStateFromError() { return {failed:true}; }
  componentDidCatch() { this.props.onError?.(); }
  render() {
    return this.state.failed ? <section className="unavailable" role="alert">
      <h1>{this.props.title || '界面未能加载'}</h1>
      <p>原文件和已经保存的数据不会被修改。重新载入后可以继续。</p>
      <button className="button" onClick={()=>this.props.local ? this.setState({failed:false}) : location.reload()}>重新载入</button>
    </section> : this.props.children;
  }
}
